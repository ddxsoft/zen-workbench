use crate::{
    discovery::{
        cleanup_stale_workbench_if_pid_matches, discover_if_present, is_pid_alive,
        WorkbenchDiscovery,
    },
    error::{redact_secrets, DesktopError, DesktopResult},
    profile::ensure_workspace_profile_ready,
    sse::SseRegistry,
    state::{compute_instance_id, MAX_MANAGED_SIDECARS, MIN_MANAGED_SIDECARS},
};
use futures_util::{stream, StreamExt, TryStreamExt};
use reqwest::{Client, Method, RequestBuilder};
use serde::Serialize;
use serde_json::Value;
use std::{
    collections::HashMap,
    fmt,
    net::SocketAddr,
    path::{Path, PathBuf},
    process::Stdio,
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc, Weak,
    },
    time::Duration,
};
use tokio::{
    io::AsyncReadExt,
    process::{Child, Command},
    sync::{broadcast, Mutex, OwnedSemaphorePermit, RwLock, Semaphore},
    time::{sleep, timeout, Instant},
};
use zeroize::Zeroizing;

pub fn build_origin_header(origins: &[String]) -> Option<&'static str> {
    origins
        .iter()
        .any(|o| o == "tauri://localhost")
        .then_some("tauri://localhost")
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SidecarMode {
    Managed,
    AttachedExternal,
    Stopped,
}
#[derive(Debug, Clone, Serialize)]
pub struct SidecarSummaryDto {
    pub managed_count: usize,
    pub external_count: usize,
    pub max_managed: usize,
}
#[derive(Debug, Clone, Serialize)]
pub struct SidecarStatusEvent {
    pub instance_id: String,
    pub mode: SidecarMode,
    pub status: &'static str,
    pub message: Option<String>,
    pub sidecar_summary: SidecarSummaryDto,
}

// This type deliberately has no Serialize implementation. Only the loopback
// request builder can use the secret; neither URLs nor origins come from JS.
#[derive(Clone)]
pub struct SlotConnectionSnapshot {
    pub instance_id: String,
    pub workspace_path: PathBuf,
    pub mode: SidecarMode,
    pub workspace_id: String,
    pub listen_addr: SocketAddr,
    pub pid: u32,
    pub epoch: u64,
    pub pending_eviction: bool,
    allowed_origins: Vec<String>,
    token: Zeroizing<String>,
}
impl fmt::Debug for SlotConnectionSnapshot {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("SlotConnectionSnapshot")
            .field("instance_id", &self.instance_id)
            .field("mode", &self.mode)
            .field("pid", &self.pid)
            .field("token", &"[REDACTED]")
            .finish()
    }
}
impl SlotConnectionSnapshot {
    pub(crate) fn check_payload(&self, body: &Value) -> DesktopResult<()> {
        fn contains(v: &Value, token: &str) -> bool {
            match v {
                Value::String(s) => s.contains(token),
                Value::Array(a) => a.iter().any(|v| contains(v, token)),
                Value::Object(m) => m
                    .iter()
                    .any(|(k, v)| k.contains(token) || contains(v, token)),
                _ => false,
            }
        }
        if contains(body, &self.token) {
            return Err(DesktopError::invalid_request(
                "Response contained an engine credential",
            ));
        }
        Ok(())
    }
    fn new(ws: &Path, doc: WorkbenchDiscovery, mode: SidecarMode) -> Self {
        Self {
            instance_id: compute_instance_id(ws),
            workspace_path: ws.into(),
            workspace_id: String::new(),
            mode,
            listen_addr: doc.listen_addr,
            pid: doc.pid,
            epoch: 0,
            pending_eviction: false,
            allowed_origins: doc.allowed_origins,
            token: doc.bootstrap_token,
        }
    }
    pub(crate) fn request(&self, client: &Client, method: Method, path: &str) -> RequestBuilder {
        let mut request = client
            .request(
                method,
                format!("http://{}/api/workbench/v1{}", self.listen_addr, path),
            )
            .bearer_auth(self.token.as_str());
        if let Some(origin) = build_origin_header(&self.allowed_origins) {
            request = request.header("Origin", origin);
        }
        request
    }
}
pub type SlotSnapshot = SlotConnectionSnapshot;

#[cfg(windows)]
struct ManagedJobGuard(std::os::windows::io::OwnedHandle);
#[cfg(windows)]
impl ManagedJobGuard {
    fn attach(child: &Child) -> std::io::Result<Self> {
        use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
        use windows_sys::Win32::System::JobObjects::*;
        let process = child
            .raw_handle()
            .ok_or_else(|| std::io::Error::other("Missing child handle"))?;
        // SAFETY: the newly created job is owned exactly once. Both handles are
        // live through assignment; closing the last job handle also kills descendants.
        unsafe {
            let raw = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if raw.is_null() {
                return Err(std::io::Error::last_os_error());
            }
            let job = OwnedHandle::from_raw_handle(raw);
            let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            if SetInformationJobObject(
                job.as_raw_handle(),
                JobObjectExtendedLimitInformation,
                std::ptr::from_ref(&info).cast(),
                std::mem::size_of_val(&info) as u32,
            ) == 0
                || AssignProcessToJobObject(job.as_raw_handle(), process) == 0
            {
                return Err(std::io::Error::last_os_error());
            }
            Ok(Self(job))
        }
    }
    fn terminate(&self) {
        use std::os::windows::io::AsRawHandle;
        // SAFETY: the owned handle stays live until the child has been reaped.
        unsafe {
            windows_sys::Win32::System::JobObjects::TerminateJobObject(self.0.as_raw_handle(), 1);
        }
    }
}
#[cfg(unix)]
struct ManagedJobGuard(i32);
#[cfg(unix)]
impl ManagedJobGuard {
    fn signal(&self, sig: i32) {
        // SAFETY: this is the private group created for the managed child.
        unsafe {
            libc::killpg(self.0, sig);
        }
    }
}
#[cfg(unix)]
impl Drop for ManagedJobGuard {
    fn drop(&mut self) {
        self.signal(libc::SIGKILL);
    }
}

struct ManagedChildHandle {
    child: Child,
    job: ManagedJobGuard,
    _permit: OwnedSemaphorePermit,
    stderr: Arc<std::sync::Mutex<Zeroizing<Vec<u8>>>>,
    reader: tokio::task::JoinHandle<()>,
}
impl ManagedChildHandle {
    async fn spawn(
        bin: &Path,
        profile: &Path,
        permit: OwnedSemaphorePermit,
    ) -> DesktopResult<Self> {
        if !bin.is_file() {
            return Err(DesktopError::sidecar_missing("Missing zen-personal binary"));
        }
        let mut cmd = Command::new(dunce::canonicalize(bin)?);
        // The service prioritizes these CLI environment variables over its
        // profile. Inheriting them could silently merge two workspaces.
        cmd.env_remove("ZEN_AGENT_DATABASE_URL")
            .env_remove("ZEN_AGENT_WORKSPACE_ROOT")
            .current_dir(
                profile
                    .parent()
                    .ok_or_else(|| DesktopError::invalid_request("Missing workspace"))?,
            );
        cmd.arg("serve")
            .arg("--profile-dir")
            .arg(profile)
            .args(["--bind-address", "127.0.0.1:0"])
            .kill_on_drop(true)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped());
        #[cfg(windows)]
        cmd.creation_flags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW);
        #[cfg(unix)]
        cmd.process_group(0);
        let mut child = cmd.spawn()?;
        #[cfg(windows)]
        let job = match ManagedJobGuard::attach(&child) {
            Ok(j) => j,
            Err(e) => {
                let _ = child.kill().await;
                return Err(e.into());
            }
        };
        #[cfg(unix)]
        let job = ManagedJobGuard(child.id().unwrap() as i32);
        let mut pipe = child.stderr.take().unwrap();
        let stderr = Arc::new(std::sync::Mutex::new(Zeroizing::new(Vec::with_capacity(
            8192,
        ))));
        let ring = stderr.clone();
        let reader = tokio::spawn(async move {
            let mut buf = Zeroizing::new([0u8; 1024]);
            while let Ok(n) = pipe.read(&mut buf[..]).await {
                if n == 0 {
                    break;
                }
                let mut tail = ring.lock().unwrap();
                let discard = (tail.len() + n).saturating_sub(8192);
                tail.drain(..discard);
                tail.extend_from_slice(&buf[..n]);
            }
        });
        Ok(Self {
            child,
            job,
            stderr,
            reader,
            _permit: permit,
        })
    }
    fn diagnostic(&self) -> String {
        redact_secrets(&String::from_utf8_lossy(&self.stderr.lock().unwrap()))
    }
    async fn stop(&mut self) {
        #[cfg(windows)]
        {
            self.job.terminate();
            let _ = self.child.start_kill();
        }
        #[cfg(unix)]
        {
            self.job.signal(libc::SIGTERM);
            if timeout(Duration::from_secs(5), self.child.wait())
                .await
                .is_err()
            {
                self.job.signal(libc::SIGKILL);
            }
        }
        let _ = self.child.wait().await;
        if timeout(Duration::from_millis(300), &mut self.reader)
            .await
            .is_err()
        {
            self.reader.abort();
        }
    }
}

enum SidecarOwnership {
    Managed(Box<ManagedChildHandle>),
    AttachedExternal,
}
struct SidecarSlot {
    connection: SlotSnapshot,
    ownership: SidecarOwnership,
    last_used: Instant,
    first_epoch: u64,
}
impl fmt::Debug for SidecarSlot {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        self.connection.fmt(f)
    }
}
impl SidecarSlot {
    async fn stop(mut self) {
        if let SidecarOwnership::Managed(ref mut child) = self.ownership {
            child.stop().await;
            cleanup_stale_workbench_if_pid_matches(
                &self.connection.workspace_path,
                self.connection.pid,
            );
        }
    }
}

pub struct SidecarPool {
    bin: PathBuf,
    max: usize,
    permits: Arc<Semaphore>,
    pub(crate) client: Client,
    pub sse_registry: Arc<SseRegistry>,
    slots: Mutex<HashMap<String, SidecarSlot>>,
    locks: Mutex<HashMap<String, Weak<Mutex<()>>>>,
    pub active_instance_id: Arc<RwLock<Option<String>>>,
    lifecycle: RwLock<()>,
    eviction: Mutex<()>,
    closed: AtomicBool,
    next_epoch: AtomicU64,
    events: broadcast::Sender<SidecarStatusEvent>,
}

fn task_idle(session: &Value) -> Option<bool> {
    let state = session.get("latest_task_lifecycle_state")?;
    Some(
        state.is_null()
            || matches!(
                state.as_str()?.to_ascii_lowercase().as_str(),
                "completed" | "failed" | "canceled" | "cancelled"
            ),
    )
}

impl SidecarPool {
    pub fn new(bin: PathBuf, max: usize, sse_registry: Arc<SseRegistry>) -> DesktopResult<Self> {
        let max = max.clamp(MIN_MANAGED_SIDECARS, MAX_MANAGED_SIDECARS);
        let client = Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(3))
            .build()
            .map_err(|_| DesktopError::unavailable("Cannot initialize loopback client"))?;
        Ok(Self {
            bin,
            max,
            next_epoch: AtomicU64::new(0),
            permits: Arc::new(Semaphore::new(max + 2)),
            client,
            sse_registry,
            slots: Mutex::default(),
            locks: Mutex::default(),
            active_instance_id: Arc::default(),
            lifecycle: RwLock::default(),
            eviction: Mutex::default(),
            closed: AtomicBool::new(false),
            events: broadcast::channel(64).0,
        })
    }
    pub fn subscribe(&self) -> broadcast::Receiver<SidecarStatusEvent> {
        self.events.subscribe()
    }
    async fn notify(&self, slot: &SlotSnapshot, status: &'static str, message: Option<String>) {
        let _ = self.events.send(SidecarStatusEvent {
            instance_id: slot.instance_id.clone(),
            mode: if matches!(status, "stopped" | "crashed") {
                SidecarMode::Stopped
            } else {
                slot.mode
            },
            status,
            message: message.map(|s| redact_secrets(&s)),
            sidecar_summary: self.summary().await,
        });
    }
    async fn lock_workspace(&self, id: &str) -> tokio::sync::OwnedMutexGuard<()> {
        let lock = {
            let mut locks = self.locks.lock().await;
            locks.retain(|_, w| w.strong_count() > 0);
            let weak = locks.entry(id.into()).or_default();
            weak.upgrade().unwrap_or_else(|| {
                let lock = Arc::new(Mutex::new(()));
                *weak = Arc::downgrade(&lock);
                lock
            })
        };
        lock.lock_owned().await
    }
    pub async fn snapshot(&self, id: &str) -> Option<SlotSnapshot> {
        self.slots
            .lock()
            .await
            .get(id)
            .map(|s| s.connection.clone())
    }
    pub async fn connection(&self, id: &str) -> DesktopResult<SlotSnapshot> {
        let mut slots = self.slots.lock().await;
        let slot = slots
            .get_mut(id)
            .ok_or_else(|| DesktopError::unavailable("Workspace is not running"))?;
        slot.last_used = Instant::now();
        Ok(slot.connection.clone())
    }
    pub async fn summary(&self) -> SidecarSummaryDto {
        let slots = self.slots.lock().await;
        let managed_count = slots
            .values()
            .filter(|s| s.connection.mode == SidecarMode::Managed)
            .count();
        SidecarSummaryDto {
            managed_count,
            external_count: slots.len() - managed_count,
            max_managed: self.max,
        }
    }
    async fn get_json(&self, slot: &SlotSnapshot, path: &str) -> Option<Value> {
        let mut response = slot
            .request(&self.client, Method::GET, path)
            .header("Accept", "application/json")
            .send()
            .await
            .ok()?;
        if response.status() != 200 {
            return None;
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.ok()? {
            if bytes.len() + chunk.len() > 16 * 1024 * 1024 {
                return None;
            }
            bytes.extend_from_slice(&chunk);
        }
        let doc: Value = serde_json::from_slice(&bytes).ok()?;
        (doc["schema_version"] == "zen.workbench/v1").then_some(doc)
    }
    async fn probe(
        &self,
        ws: &Path,
        doc: WorkbenchDiscovery,
        mode: SidecarMode,
    ) -> Option<SlotSnapshot> {
        if !is_pid_alive(doc.pid) {
            return None;
        }
        let mut slot = SlotSnapshot::new(ws, doc, mode);
        let caps = timeout(
            Duration::from_secs(1),
            self.get_json(&slot, "/capabilities"),
        )
        .await
        .ok()??;
        slot.check_payload(&caps).ok()?;
        slot.workspace_id = caps["workspace_id"]
            .as_str()
            .filter(|s| !s.is_empty())?
            .into();
        Some(slot)
    }
    async fn external(&self, ws: &Path) -> DesktopResult<Option<SlotSnapshot>> {
        match discover_if_present(ws)? {
            Some(doc) => Ok(self.probe(ws, doc, SidecarMode::AttachedExternal).await),
            None => Ok(None),
        }
    }

    async fn start(
        &self,
        ws: &Path,
        profile: &Path,
    ) -> DesktopResult<(SlotSnapshot, SidecarOwnership)> {
        if let Some(slot) = self.external(ws).await? {
            return Ok((slot, SidecarOwnership::AttachedExternal));
        }
        if self.permits.available_permits() == 0 {
            self.reap_idle().await;
        }
        let permit = self
            .permits
            .clone()
            .try_acquire_owned()
            .map_err(|_| DesktopError::busy("All workspace engines are busy"))?;
        let mut child = ManagedChildHandle::spawn(&self.bin, profile, permit).await?;
        let pid = child.child.id().unwrap();
        let ready = timeout(Duration::from_secs(15), async {
            loop {
                if child.child.try_wait()?.is_some() {
                    return Ok::<_, DesktopError>(None);
                }
                if let Some(doc) = discover_if_present(ws)? {
                    if doc.pid == pid {
                        if let Some(slot) = self.probe(ws, doc, SidecarMode::Managed).await {
                            return Ok(Some(slot));
                        }
                    }
                }
                sleep(Duration::from_millis(100)).await;
            }
        })
        .await;
        if let Ok(Ok(Some(slot))) = ready {
            return Ok((slot, SidecarOwnership::Managed(Box::new(child))));
        }
        child.stop().await;
        cleanup_stale_workbench_if_pid_matches(ws, pid);
        let diagnostic = child.diagnostic();
        if ready.is_err() {
            return Err(DesktopError::sidecar_start_timeout(
                "Workspace engine did not become ready within 15s",
            )
            .details(diagnostic));
        }
        if let Ok(Err(e)) = ready {
            return Err(e);
        }
        if diagnostic.contains("profile_in_use") {
            let retry = async {
                loop {
                    if let Some(slot) = self.external(ws).await? {
                        return Ok((slot, SidecarOwnership::AttachedExternal));
                    }
                    sleep(Duration::from_millis(200)).await;
                }
            };
            if let Ok(result) = timeout(Duration::from_secs(3), retry).await {
                return result;
            }
        }
        Err(
            DesktopError::sidecar_exited("Workspace engine exited during startup")
                .details(diagnostic),
        )
    }
    pub async fn ensure_workspace(&self, ws: &Path) -> DesktopResult<SlotSnapshot> {
        self.ensure(ws, false).await
    }
    pub async fn restart_workspace(&self, ws: &Path) -> DesktopResult<SlotSnapshot> {
        self.ensure(ws, true).await
    }
    async fn ensure(&self, ws: &Path, restart: bool) -> DesktopResult<SlotSnapshot> {
        let _life = self.lifecycle.read().await;
        if self.closed.load(Ordering::Acquire) {
            return Err(DesktopError::cancelled("Desktop is shutting down"));
        }
        // Verbatim Windows paths contain a '?' which the SQLite URL parser rejects.
        let ws = dunce::canonicalize(ws)?;
        let id = compute_instance_id(&ws);
        let _guard = self.lock_workspace(&id).await;
        // Never patch an untrusted workspace or reuse a cached connection
        // before checking the current discovery document.
        let discovery = discover_if_present(&ws)?;
        let existing = self.snapshot(&id).await;
        if restart
            && existing
                .as_ref()
                .is_some_and(|s| s.mode == SidecarMode::AttachedExternal)
        {
            // An explicit restart must never convert an external engine to managed.
            crate::profile::validate_existing_profile(&ws)?;
            let mut slot = self
                .external(&ws)
                .await?
                .ok_or_else(|| DesktopError::unavailable("External workspace is offline"))?;
            slot.epoch = self.next_epoch.fetch_add(1, Ordering::Relaxed);
            self.sse_registry.cancel_for_instance(&id);
            self.slots.lock().await.insert(
                id.clone(),
                SidecarSlot {
                    first_epoch: slot.epoch,
                    connection: slot.clone(),
                    ownership: SidecarOwnership::AttachedExternal,
                    last_used: Instant::now(),
                },
            );
            *self.active_instance_id.write().await = Some(id);
            self.notify(&slot, "ready", None).await;
            return Ok(slot);
        }
        let path = ws.clone();
        let bin = self.bin.clone();
        let profile =
            tokio::task::spawn_blocking(move || ensure_workspace_profile_ready(&path, &bin))
                .await
                .map_err(|_| DesktopError::io("Profile task failed"))??;
        if let Some(existing) = existing {
            let healthy = !restart
                && discovery.as_ref().is_some_and(|d| {
                    d.pid == existing.pid
                        && d.listen_addr == existing.listen_addr
                        && d.bootstrap_token == existing.token
                        && d.allowed_origins == existing.allowed_origins
                })
                && is_pid_alive(existing.pid)
                && timeout(
                    Duration::from_secs(1),
                    self.get_json(&existing, "/capabilities"),
                )
                .await
                .ok()
                .flatten()
                .is_some();
            if healthy {
                let mut slots = self.slots.lock().await;
                if let Some(s) = slots.get_mut(&id) {
                    s.last_used = Instant::now();
                    s.connection.pending_eviction = false;
                    *self.active_instance_id.write().await = Some(id);
                    return Ok(s.connection.clone());
                }
            } else if existing.mode == SidecarMode::Managed
                && !restart
                && is_pid_alive(existing.pid)
            {
                // A transient probe failure is not permission to kill a potentially busy engine.
                return Err(DesktopError::unavailable(
                    "Workspace engine is not responding",
                ));
            }
            self.remove(&id).await;
        }
        let (mut connection, ownership) = self.start(&ws, &profile).await?;
        connection.epoch = self.next_epoch.fetch_add(1, Ordering::Relaxed);
        {
            let mut slots = self.slots.lock().await;
            slots.insert(
                id.clone(),
                SidecarSlot {
                    first_epoch: connection.epoch,
                    connection: connection.clone(),
                    ownership,
                    last_used: Instant::now(),
                },
            );
            *self.active_instance_id.write().await = Some(id);
        }
        self.reap_idle().await;
        self.notify(&connection, "ready", None).await;
        Ok(connection)
    }
    pub async fn refresh_external_slot(
        &self,
        id: &str,
        seen_epoch: u64,
    ) -> DesktopResult<SlotSnapshot> {
        let _lock = self.lock_workspace(id).await;
        // A different generation can own the same path after an explicit
        // restart. Never deliver an old write to the replacement process.
        let current = {
            let slots = self.slots.lock().await;
            let slot = slots
                .get(id)
                .ok_or_else(|| DesktopError::unavailable("Workspace was closed"))?;
            if slot.connection.mode != SidecarMode::AttachedExternal
                || seen_epoch < slot.first_epoch
                || seen_epoch > slot.connection.epoch
            {
                return Err(DesktopError::cancelled("Workspace connection was replaced"));
            }
            slot.connection.clone()
        };
        crate::profile::validate_existing_profile(&current.workspace_path)?;
        if current.epoch != seen_epoch {
            return Ok(current);
        }
        let mut refreshed = self
            .external(&current.workspace_path)
            .await?
            .ok_or_else(|| DesktopError::unavailable("External engine refresh failed"))?;
        refreshed.epoch = self.next_epoch.fetch_add(1, Ordering::Relaxed);
        let mut slots = self.slots.lock().await;
        let slot = slots
            .get_mut(id)
            .ok_or_else(|| DesktopError::unavailable("Workspace was closed"))?;
        slot.connection = refreshed.clone();
        Ok(refreshed)
    }

    async fn idle(&self, slot: &SlotSnapshot) -> Option<bool> {
        let sessions = self.get_json(slot, "/sessions?limit=20").await?;
        let items = sessions["items"].as_array()?;
        if items.len() > 20 {
            return None;
        }
        // v0.34.0 omits task state in the list. A missing field is not evidence
        // of idleness. Bound detail and shell requests together under one deadline.
        let mut probes = Vec::new();
        for (index, session) in items.iter().enumerate() {
            let id = session["session_id"].as_str()?;
            if matches!(id, "" | "." | "..") {
                return None;
            }
            let escaped =
                percent_encoding::utf8_percent_encode(id, percent_encoding::NON_ALPHANUMERIC);
            let path = format!("/sessions/{escaped}");
            if session.get("latest_task_lifecycle_state").is_some() {
                if !task_idle(session)? {
                    return Some(false);
                }
            } else {
                probes.push((path.clone(), false));
            }
            if index < 4 {
                probes.push((format!("{path}/shell-runs"), true));
            }
        }
        let sessions = stream::iter(probes)
            .map(|(path, shell)| async move {
                let response = self.get_json(slot, &path).await.ok_or(())?;
                if shell {
                    Ok::<bool, ()>(response["active"].as_array().ok_or(())?.is_empty())
                } else {
                    task_idle(&response).ok_or(())
                }
            })
            .buffer_unordered(4)
            .try_collect::<Vec<_>>();
        let (sessions, programs) =
            tokio::join!(sessions, self.get_json(slot, "/programs/runs?limit=10"));
        Some(
            sessions.ok()?.into_iter().all(|idle| idle)
                && programs?["items"].as_array()?.iter().all(|item| {
                    item["state"]
                        .as_str()
                        .is_some_and(|s| s.eq_ignore_ascii_case("finished"))
                }),
        )
    }
    pub async fn probe_slot_busy(&self, slot: &SlotSnapshot) -> bool {
        self.sse_registry.count(&slot.instance_id) > 0
            || !matches!(
                timeout(Duration::from_millis(500), self.idle(slot)).await,
                Ok(Some(true))
            )
    }

    async fn drain(&self, slot: SidecarSlot) {
        let snapshot = slot.connection.clone();
        self.sse_registry.cancel_for_instance(&snapshot.instance_id);
        self.notify(&snapshot, "draining", None).await;
        slot.stop().await;
        self.notify(&snapshot, "stopped", None).await;
    }
    pub async fn remove_inactive(&self, id: &str) -> DesktopResult<()> {
        let _guard = self.lock_workspace(id).await;
        if self.active_instance_id.read().await.as_deref() == Some(id) {
            return Ok(());
        }
        if let Some(slot) = self.snapshot(id).await {
            if slot.mode == SidecarMode::Managed && self.probe_slot_busy(&slot).await {
                return Err(DesktopError::busy(
                    "Workspace is busy. Retry removal when idle.",
                ));
            }
            self.remove(id).await;
        }
        Ok(())
    }
    async fn remove(&self, id: &str) {
        let old = self.slots.lock().await.remove(id);
        if let Some(slot) = old {
            self.drain(slot).await;
        }
    }
    pub async fn reap_idle(&self) {
        let _eviction = self.eviction.lock().await;
        let mut excess = self.summary().await.managed_count.saturating_sub(self.max);
        if excess == 0 {
            return;
        }
        let active = self.active_instance_id.read().await.clone();
        let mut candidates: Vec<_> = self
            .slots
            .lock()
            .await
            .values()
            .filter(|s| {
                s.connection.mode == SidecarMode::Managed
                    && Some(&s.connection.instance_id) != active.as_ref()
            })
            .map(|s| (s.last_used, s.connection.clone()))
            .collect();
        candidates.sort_by_key(|(t, _)| *t);
        let mut deferred = Vec::new();
        for (last, snap) in candidates {
            let id = &snap.instance_id;
            if self.probe_slot_busy(&snap).await {
                deferred.push(id.clone());
                continue;
            }
            let removed = {
                let mut slots = self.slots.lock().await;
                if self.active_instance_id.read().await.as_ref() == Some(id)
                    || self.sse_registry.count(id) != 0
                    || !slots
                        .get(id)
                        .is_some_and(|s| s.last_used == last && s.connection.pid == snap.pid)
                {
                    continue;
                }
                slots.remove(id)
            };
            if let Some(slot) = removed {
                self.drain(slot).await;
                excess -= 1;
                if excess == 0 {
                    break;
                }
            }
        }
        for slot in self.slots.lock().await.values_mut() {
            slot.connection.pending_eviction = deferred
                .iter()
                .take(excess)
                .any(|id| *id == slot.connection.instance_id);
        }
    }
    pub async fn reap_crashed(&self) {
        let mut dead = vec![];
        {
            let mut slots = self.slots.lock().await;
            let ids: Vec<_> = slots
                .iter_mut()
                .filter_map(|(id, slot)| match &mut slot.ownership {
                    SidecarOwnership::Managed(child) => child
                        .child
                        .try_wait()
                        .ok()
                        .flatten()
                        .map(|_| (id.clone(), child.diagnostic())),
                    _ => None,
                })
                .collect();
            for (id, message) in ids {
                if let Some(slot) = slots.remove(&id) {
                    dead.push((slot, message));
                }
            }
        }
        for (slot, msg) in dead {
            let snapshot = slot.connection.clone();
            self.sse_registry.cancel_for_instance(&snapshot.instance_id);
            slot.stop().await;
            self.notify(&snapshot, "crashed", Some(msg)).await;
        }
    }
    pub async fn shutdown_all(&self) {
        self.closed.store(true, Ordering::Release);
        let _life = self.lifecycle.write().await;
        let _eviction = self.eviction.lock().await;
        self.sse_registry.cancel_all();
        let slots = std::mem::take(&mut *self.slots.lock().await);
        futures_util::future::join_all(slots.into_values().map(SidecarSlot::stop)).await;
        *self.active_instance_id.write().await = None;
    }
}
