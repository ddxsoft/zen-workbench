use crate::{
    error::{redact_secrets, DesktopError, DesktopResult},
    profile::resolve_default_workspace_dir,
    sidecar::{SidecarMode, SidecarPool, SidecarSummaryDto, SlotSnapshot},
    sse::{IncrementalSseParser, SseChannelMessage, SseRegistry},
    state::{compute_instance_id, workspace_label, DesktopState, DesktopStateStore},
};
use reqwest::{
    header::{HeaderMap, HeaderName, HeaderValue},
    Method, Response,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::Duration,
};
use tauri::{ipc::Channel, State};
use tokio::sync::{watch, Mutex, RwLock};
use tokio_util::sync::CancellationToken;

pub const MAX_FETCH_RESPONSE_BYTES: usize = 16 * 1024 * 1024;
pub type FetchAbortRegistry = SseRegistry;

#[derive(Deserialize)]
pub enum HttpMethod {
    GET,
    POST,
    PUT,
    DELETE,
}
impl From<HttpMethod> for Method {
    fn from(m: HttpMethod) -> Self {
        match m {
            HttpMethod::GET => Method::GET,
            HttpMethod::POST => Method::POST,
            HttpMethod::PUT => Method::PUT,
            HttpMethod::DELETE => Method::DELETE,
        }
    }
}
#[derive(Deserialize)]
pub struct WorkbenchFetchRequest {
    pub request_id: String,
    pub instance_id: String,
    pub method: HttpMethod,
    pub path: String,
    pub body: Option<Value>,
    pub headers: Option<HashMap<String, String>>,
}
#[derive(Debug, Serialize)]
pub struct WorkbenchFetchResponse {
    pub status: u16,
    pub body: Option<Value>,
    pub raw_error_text: Option<String>,
}
#[derive(Deserialize)]
pub struct WorkbenchOpenSseRequest {
    pub stream_id: String,
    pub instance_id: String,
    pub path: String,
    pub last_event_id: Option<String>,
}

pub fn validate_relative_api_path(path: &str) -> DesktopResult<()> {
    let bad = || DesktopError::invalid_request("Unsafe workbench path");
    if !path.starts_with('/')
        || path.starts_with("//")
        || path.contains('#')
        || path.chars().any(char::is_control)
    {
        return Err(bad());
    }
    let part = path.split('?').next().unwrap_or_default();
    let decoded = percent_encoding::percent_decode_str(part)
        .decode_utf8()
        .map_err(|_| bad())?;
    if decoded.contains("://")
        || decoded.contains('\\')
        || decoded.chars().any(char::is_control)
        || decoded.split('/').any(|s| matches!(s, "." | ".."))
    {
        return Err(bad());
    }
    Ok(())
}

fn check_id(id: &str) -> DesktopResult<()> {
    if id.is_empty() || id.len() > 128 || id.chars().any(char::is_control) {
        return Err(DesktopError::invalid_request("Invalid operation id"));
    }
    Ok(())
}
fn headers(input: Option<HashMap<String, String>>) -> DesktopResult<HeaderMap> {
    let mut out = HeaderMap::new();
    let invalid = || DesktopError::invalid_request("Invalid request header");
    for (name, value) in input.unwrap_or_default() {
        let name = HeaderName::from_bytes(name.as_bytes()).map_err(|_| invalid())?;
        if matches!(
            name.as_str(),
            "authorization"
                | "cookie"
                | "host"
                | "origin"
                | "accept"
                | "content-length"
                | "transfer-encoding"
                | "connection"
                | "proxy-authorization"
                | "upgrade"
                | "trailer"
        ) {
            continue;
        }
        out.insert(name, HeaderValue::from_str(&value).map_err(|_| invalid())?);
    }
    Ok(out)
}
fn offline() -> DesktopError {
    DesktopError::unavailable("Workspace engine connection failed")
}
fn cancelled() -> DesktopError {
    DesktopError::cancelled("Request cancelled")
}

async fn read_response(
    mut response: Response,
    slot: &SlotSnapshot,
) -> DesktopResult<WorkbenchFetchResponse> {
    let status = response.status().as_u16();
    let too_large = || DesktopError::invalid_request("Workbench response exceeds 16 MiB");
    if response
        .content_length()
        .is_some_and(|n| n > MAX_FETCH_RESPONSE_BYTES as u64)
    {
        return Err(too_large());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| offline())? {
        if bytes.len() + chunk.len() > MAX_FETCH_RESPONSE_BYTES {
            return Err(too_large());
        }
        bytes.extend_from_slice(&chunk);
    }
    let mut out = WorkbenchFetchResponse {
        status,
        body: None,
        raw_error_text: None,
    };
    if !bytes.is_empty() && status != 204 {
        match serde_json::from_slice::<Value>(&bytes) {
            Ok(body) => {
                slot.check_payload(&body)?;
                out.body = Some(body);
            }
            Err(_) if !(200..300).contains(&status) => {
                out.raw_error_text = Some(redact_secrets(&String::from_utf8_lossy(&bytes)))
            }
            Err(_) => return Err(DesktopError::unavailable("Expected a JSON response")),
        }
    }
    Ok(out)
}

// Both transports retry at most once, and only for an external authentication
// failure. Never replay a write after a timeout or an ambiguous network failure.
enum Reply {
    Json(WorkbenchFetchResponse),
    Stream(Response, SlotSnapshot),
}
async fn send(
    pool: &SidecarPool,
    id: &str,
    method: Method,
    path: &str,
    headers: HeaderMap,
    body: Option<Value>,
    stream: bool,
) -> DesktopResult<Reply> {
    let mut slot = pool.connection(id).await?;
    for attempt in 0..=1 {
        let mut req = slot
            .request(&pool.client, method.clone(), path)
            .headers(headers.clone())
            .header(
                "Accept",
                if stream {
                    "text/event-stream"
                } else {
                    "application/json"
                },
            );
        if let Some(ref body) = body {
            req = req.json(body);
        }
        let response = tokio::time::timeout(Duration::from_secs(60), req.send())
            .await
            .map_err(|_| offline())?
            .map_err(|_| offline())?;
        if stream && response.status().is_success() {
            return Ok(Reply::Stream(response, slot));
        }
        let json = tokio::time::timeout(Duration::from_secs(60), read_response(response, &slot))
            .await
            .map_err(|_| offline())??;
        if attempt == 0
            && slot.mode == SidecarMode::AttachedExternal
            && json.status == 401
            && json.body.as_ref().is_some_and(|b| {
                b["schema_version"] == "zen.workbench.error/v1"
                    && b["error"] == "workbench.unauthenticated"
            })
        {
            if let Ok(new) = pool.refresh_external_slot(id, slot.epoch).await {
                slot = new;
                continue;
            }
        }
        return Ok(Reply::Json(json));
    }
    unreachable!()
}

struct Registration {
    registry: Arc<SseRegistry>,
    id: String,
    token: Arc<CancellationToken>,
}
impl Registration {
    fn new(registry: &Arc<SseRegistry>, id: String, instance: &str) -> DesktopResult<Self> {
        check_id(&id)?;
        let token = registry.register(&id, instance);
        Ok(Self {
            registry: registry.clone(),
            id,
            token,
        })
    }
}
impl Drop for Registration {
    fn drop(&mut self) {
        self.registry.finish(&self.id, &self.token);
    }
}

pub async fn execute_workbench_fetch(
    rt: &AppRuntime,
    request: WorkbenchFetchRequest,
) -> DesktopResult<WorkbenchFetchResponse> {
    rt.check_running()?;
    validate_relative_api_path(&request.path)?;
    let registration =
        Registration::new(&rt.fetch_registry, request.request_id, &request.instance_id)?;
    let operation = send(
        &rt.pool,
        &request.instance_id,
        request.method.into(),
        &request.path,
        headers(request.headers)?,
        request.body,
        false,
    );
    tokio::select! {
        biased;
        _ = registration.token.cancelled() => Err(cancelled()),
        response = operation => match response? {
            Reply::Json(json) => Ok(json),
            Reply::Stream(..) => unreachable!(),
        }
    }
}
pub async fn execute_workbench_abort_fetch(
    rt: &AppRuntime,
    request_id: String,
) -> DesktopResult<()> {
    check_id(&request_id)?;
    rt.fetch_registry.cancel(&request_id);
    Ok(())
}
pub trait SseMessageSink: Send + Sync + 'static {
    fn send(&self, msg: SseChannelMessage) -> DesktopResult<()>;
}
impl SseMessageSink for Channel<SseChannelMessage> {
    fn send(&self, msg: SseChannelMessage) -> DesktopResult<()> {
        Channel::send(self, msg).map_err(|_| cancelled())
    }
}
impl SseMessageSink for tokio::sync::mpsc::UnboundedSender<SseChannelMessage> {
    fn send(&self, msg: SseChannelMessage) -> DesktopResult<()> {
        Self::send(self, msg).map_err(|_| cancelled())
    }
}

fn sse_error(response: WorkbenchFetchResponse) -> SseChannelMessage {
    let status = response.status;
    let body = response.body.unwrap_or_default();
    let code = body["error"].as_str().unwrap_or(if status == 401 {
        "workbench.unauthenticated"
    } else {
        "workbench.http_error"
    });
    let message = body["message"]
        .as_str()
        .or(response.raw_error_text.as_deref())
        .unwrap_or("Cannot open event stream");
    SseChannelMessage::Error {
        status,
        code: redact_secrets(code),
        message: redact_secrets(message),
        retryable: body["retryable"].as_bool().unwrap_or(status >= 500),
    }
}

async fn stream_events(
    pool: &SidecarPool,
    request: &WorkbenchOpenSseRequest,
    headers: HeaderMap,
    sink: &impl SseMessageSink,
) -> DesktopResult<SseChannelMessage> {
    let (mut response, slot) = match send(
        pool,
        &request.instance_id,
        Method::GET,
        &request.path,
        headers,
        None,
        true,
    )
    .await?
    {
        Reply::Json(error) => return Ok(sse_error(error)),
        Reply::Stream(r, s) => (r, s),
    };
    if !response
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| {
            v.split(';')
                .next()
                .unwrap_or_default()
                .trim()
                .eq_ignore_ascii_case("text/event-stream")
        })
    {
        return Err(offline());
    }
    sink.send(SseChannelMessage::Open)?;
    let mut parser = IncrementalSseParser::default();
    loop {
        let chunk = response.chunk().await.map_err(|_| offline())?;
        let events = match &chunk {
            Some(data) => parser.push_bytes(data),
            None => parser.finish(),
        };
        for event in events {
            slot.check_payload(&event)?;
            sink.send(SseChannelMessage::Event { event })?;
        }
        if chunk.is_none() {
            return Ok(SseChannelMessage::Closed);
        }
    }
}
pub async fn execute_workbench_open_sse(
    rt: &AppRuntime,
    request: WorkbenchOpenSseRequest,
    sink: impl SseMessageSink,
) -> DesktopResult<()> {
    rt.check_running()?;
    validate_relative_api_path(&request.path)?;
    let mut headers = HeaderMap::new();
    if let Some(id) = &request.last_event_id {
        headers.insert(
            "last-event-id",
            HeaderValue::from_str(id)
                .map_err(|_| DesktopError::invalid_request("Invalid Last-Event-ID"))?,
        );
    }
    let registration = Registration::new(
        &rt.sse_registry,
        request.stream_id.clone(),
        &request.instance_id,
    )?;
    if registration.token.is_cancelled() {
        return Ok(());
    }
    let pool = rt.pool.clone();
    tokio::spawn(async move {
        let result = tokio::select! {
            biased;
            _ = registration.token.cancelled() => Ok(SseChannelMessage::Closed),
            result = stream_events(&pool, &request, headers, &sink) => result,
        };
        let terminal = match result {
            Ok(msg) => msg,
            Err(e) if e.code == "desktop.cancelled" => SseChannelMessage::Closed,
            Err(e) => SseChannelMessage::Error {
                status: 503,
                code: "workbench.unavailable".into(),
                message: e.to_string(),
                retryable: true,
            },
        };
        drop(registration);
        let _ = sink.send(terminal);
    });
    Ok(())
}
pub async fn execute_workbench_close_sse(rt: &AppRuntime, stream_id: String) -> DesktopResult<()> {
    check_id(&stream_id)?;
    rt.sse_registry.cancel(&stream_id);
    Ok(())
}

#[derive(Clone, Serialize)]
pub struct WorkspaceReadyPayload {
    pub instance_id: String,
    pub label: String,
    pub path: String,
    pub workspace_id: String,
    pub mode: SidecarMode,
    pub recent_workspaces: Vec<RecentWorkspaceDto>,
    pub sidecar_summary: SidecarSummaryDto,
}
#[derive(Clone, Serialize)]
pub struct RecentWorkspaceDto {
    pub instance_id: String,
    pub label: String,
    pub path: String,
    pub last_opened_at: String,
    pub mode: SidecarMode,
}
#[derive(Serialize)]
pub struct WorkspaceListPayload {
    pub active_instance_id: Option<String>,
    pub recent_workspaces: Vec<RecentWorkspaceDto>,
    pub sidecar_summary: SidecarSummaryDto,
}
#[derive(Serialize)]
pub struct DesktopBootstrapPayload {
    pub active_workspace: WorkspaceReadyPayload,
    pub recent_workspaces: Vec<RecentWorkspaceDto>,
    pub sidecar_summary: SidecarSummaryDto,
}

pub struct AppRuntime {
    pub pool: Arc<SidecarPool>,
    pub sse_registry: Arc<SseRegistry>,
    pub fetch_registry: Arc<FetchAbortRegistry>,
    pub state_store: Arc<Mutex<DesktopStateStore>>,
    pub active_instance_id: Arc<RwLock<Option<String>>>,
    pub is_quitting: Arc<AtomicBool>,
    pub close_to_tray: bool,
    pub shutdown_complete: AtomicBool,
    desktop: Mutex<DesktopState>,
    changed: watch::Sender<()>,
}
impl AppRuntime {
    pub fn new(bin: PathBuf, store: DesktopStateStore) -> DesktopResult<Self> {
        let desktop = store.load_or_default()?;
        let sse_registry = Arc::new(SseRegistry::default());
        let pool = Arc::new(SidecarPool::new(
            bin,
            desktop.preferences.max_managed_sidecars,
            sse_registry.clone(),
        )?);
        Ok(Self {
            active_instance_id: pool.active_instance_id.clone(),
            pool,
            sse_registry,
            fetch_registry: Arc::default(),
            state_store: Arc::new(Mutex::new(store)),
            is_quitting: Arc::default(),
            shutdown_complete: AtomicBool::new(false),
            close_to_tray: desktop.preferences.close_to_tray,
            desktop: Mutex::new(desktop),
            changed: watch::channel(()).0,
        })
    }
    pub fn changes(&self) -> watch::Receiver<()> {
        self.changed.subscribe()
    }
    fn check_running(&self) -> DesktopResult<()> {
        if self.is_quitting.load(Ordering::SeqCst) {
            Err(cancelled())
        } else {
            Ok(())
        }
    }
    pub async fn shutdown(&self) -> DesktopResult<()> {
        self.is_quitting.store(true, Ordering::SeqCst);
        self.sse_registry.cancel_all();
        self.fetch_registry.cancel_all();
        self.pool.shutdown_all().await;
        let desktop = self.desktop.lock().await;
        let result = self.state_store.lock().await.save_atomic(&desktop);
        self.shutdown_complete.store(true, Ordering::SeqCst);
        result
    }
    async fn activate(&self, path: &Path, restart: bool) -> DesktopResult<WorkspaceReadyPayload> {
        self.check_running()?;
        let slot = if restart {
            self.pool.restart_workspace(path).await?
        } else {
            self.pool.ensure_workspace(path).await?
        };
        let records = {
            let mut desktop = self.desktop.lock().await;
            self.check_running()?;
            desktop.record_workspace_opened(&slot.workspace_path);
            self.state_store.lock().await.save_atomic(&desktop)?;
            desktop.recent_workspaces.clone()
        };
        self.changed.send_replace(());
        let list = self.list_records(records).await;
        Ok(WorkspaceReadyPayload {
            instance_id: slot.instance_id,
            label: workspace_label(&slot.workspace_path),
            path: slot.workspace_path.to_string_lossy().into_owned(),
            mode: slot.mode,
            workspace_id: slot.workspace_id,
            recent_workspaces: list.recent_workspaces,
            sidecar_summary: list.sidecar_summary,
        })
    }
    async fn list_records(
        &self,
        records: Vec<crate::state::RecentWorkspaceRecord>,
    ) -> WorkspaceListPayload {
        let mut recent_workspaces = vec![];
        for r in records {
            let mode = self
                .pool
                .snapshot(&r.instance_id)
                .await
                .map_or(SidecarMode::Stopped, |s| s.mode);
            recent_workspaces.push(RecentWorkspaceDto {
                instance_id: r.instance_id,
                label: r.label,
                path: r.path,
                last_opened_at: r.last_opened_at,
                mode,
            });
        }
        let active_instance_id = self.active_instance_id.read().await.clone();
        WorkspaceListPayload {
            active_instance_id,
            recent_workspaces,
            sidecar_summary: self.pool.summary().await,
        }
    }
    async fn select(&self, id: &str, restart: bool) -> DesktopResult<WorkspaceReadyPayload> {
        let path = {
            let desktop = self.desktop.lock().await;
            desktop
                .recent_workspaces
                .iter()
                .find(|r| r.instance_id == id)
                .map(|r| PathBuf::from(&r.path))
                .ok_or_else(|| DesktopError::invalid_request("Unknown workspace"))?
        };
        if compute_instance_id(&dunce::canonicalize(&path)?) != id {
            return Err(DesktopError::invalid_request("Workspace identity changed"));
        }
        self.activate(&path, restart).await
    }
}
pub async fn execute_desktop_bootstrap(rt: &AppRuntime) -> DesktopResult<DesktopBootstrapPayload> {
    let last_path = {
        let desktop = rt.desktop.lock().await;
        desktop.last_workspace_path.as_deref().map(PathBuf::from)
    };
    let path = match last_path {
        Some(p) if p.is_dir() => p,
        _ => resolve_default_workspace_dir()?,
    };
    let active_workspace = rt.activate(&path, false).await?;
    Ok(DesktopBootstrapPayload {
        recent_workspaces: active_workspace.recent_workspaces.clone(),
        sidecar_summary: active_workspace.sidecar_summary.clone(),
        active_workspace,
    })
}
pub async fn execute_desktop_open_workspace(
    rt: &AppRuntime,
    path: String,
) -> DesktopResult<WorkspaceReadyPayload> {
    rt.activate(Path::new(&path), false).await
}
pub async fn execute_desktop_switch_workspace(
    rt: &AppRuntime,
    instance_id: String,
) -> DesktopResult<WorkspaceReadyPayload> {
    rt.select(&instance_id, false).await
}
pub async fn execute_desktop_restart_workspace(
    rt: &AppRuntime,
    instance_id: String,
) -> DesktopResult<WorkspaceReadyPayload> {
    rt.select(&instance_id, true).await
}
pub async fn execute_desktop_list_workspaces(
    rt: &AppRuntime,
) -> DesktopResult<WorkspaceListPayload> {
    let records = {
        let desktop = rt.desktop.lock().await;
        desktop.recent_workspaces.clone()
    };
    Ok(rt.list_records(records).await)
}
pub async fn execute_desktop_remove_recent_workspace(
    rt: &AppRuntime,
    instance_id: String,
) -> DesktopResult<()> {
    rt.check_running()?;
    rt.pool.remove_inactive(&instance_id).await?;
    {
        let mut desktop = rt.desktop.lock().await;
        rt.check_running()?;
        let mut updated = desktop.clone();
        updated.remove_recent_workspace(&instance_id);
        rt.state_store.lock().await.save_atomic(&updated)?;
        *desktop = updated;
    }
    rt.changed.send_replace(());
    Ok(())
}

#[tauri::command]
pub async fn workbench_fetch(
    request: WorkbenchFetchRequest,
    state: State<'_, AppRuntime>,
) -> DesktopResult<WorkbenchFetchResponse> {
    execute_workbench_fetch(&state, request).await
}

#[tauri::command]
pub async fn workbench_abort_fetch(
    request_id: String,
    state: State<'_, AppRuntime>,
) -> DesktopResult<()> {
    execute_workbench_abort_fetch(&state, request_id).await
}

#[tauri::command]
pub async fn workbench_open_sse(
    request: WorkbenchOpenSseRequest,
    on_event: Channel<SseChannelMessage>,
    state: State<'_, AppRuntime>,
) -> DesktopResult<()> {
    execute_workbench_open_sse(&state, request, on_event).await
}

#[tauri::command]
pub async fn workbench_close_sse(
    stream_id: String,
    state: State<'_, AppRuntime>,
) -> DesktopResult<()> {
    execute_workbench_close_sse(&state, stream_id).await
}

#[tauri::command]
pub async fn desktop_bootstrap(
    state: State<'_, AppRuntime>,
) -> DesktopResult<DesktopBootstrapPayload> {
    execute_desktop_bootstrap(&state).await
}

#[tauri::command]
pub async fn desktop_open_workspace(
    path: String,
    state: State<'_, AppRuntime>,
) -> DesktopResult<WorkspaceReadyPayload> {
    execute_desktop_open_workspace(&state, path).await
}

#[tauri::command]
pub async fn desktop_switch_workspace(
    instance_id: String,
    state: State<'_, AppRuntime>,
) -> DesktopResult<WorkspaceReadyPayload> {
    execute_desktop_switch_workspace(&state, instance_id).await
}

#[tauri::command]
pub async fn desktop_list_workspaces(
    state: State<'_, AppRuntime>,
) -> DesktopResult<WorkspaceListPayload> {
    execute_desktop_list_workspaces(&state).await
}

#[tauri::command]
pub async fn desktop_remove_recent_workspace(
    instance_id: String,
    state: State<'_, AppRuntime>,
) -> DesktopResult<()> {
    execute_desktop_remove_recent_workspace(&state, instance_id).await
}

#[tauri::command]
pub async fn desktop_restart_workspace(
    instance_id: String,
    state: State<'_, AppRuntime>,
) -> DesktopResult<WorkspaceReadyPayload> {
    execute_desktop_restart_workspace(&state, instance_id).await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn relative_paths() {
        for valid in [
            "/capabilities",
            "/sessions?limit=50",
            "/sessions/s1/files/search?q=..&path=a..b.ts",
            "/mcp/servers/gh/grants/a%2Fb",
        ] {
            assert!(validate_relative_api_path(valid).is_ok(), "{valid}");
        }
        for invalid in [
            "capabilities",
            "/../secret",
            "/%2e%2e/secret",
            "/sessions/s1#frag",
            "/sessions\r\nX-Injected: 1",
            "/http://evil.com",
            "//host",
            "/a%2f..%2fsecret",
            "/a%5Cb",
            "/%00",
            "/http%3A%2f%2fhost",
            "/%ff",
        ] {
            assert!(validate_relative_api_path(invalid).is_err(), "{invalid}");
        }
    }
    #[test]
    fn frozen_requests() {
        let r: WorkbenchFetchRequest = serde_json::from_str(
            r#"{
            "request_id":"r", "instance_id":"ws_1", "method":"POST",
            "path":"/sessions", "body":{"title":"Test"}
        }"#,
        )
        .unwrap();
        assert_eq!(r.body.unwrap()["title"], "Test");
        let s: WorkbenchOpenSseRequest = serde_json::from_str(
            r#"{
            "stream_id":"s", "instance_id":"ws_1",
            "path":"/sessions/abc/events", "last_event_id":"23"
        }"#,
        )
        .unwrap();
        assert_eq!(s.last_event_id.as_deref(), Some("23"));
    }
}
