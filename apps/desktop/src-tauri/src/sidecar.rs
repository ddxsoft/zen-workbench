use crate::{
    discovery::{
        cleanup_stale_workbench_if_pid_matches, discover_if_present, is_pid_alive,
        WorkbenchDiscovery,
    },
    error::{redact_secrets, DesktopError, DesktopResult},
    managed::ManagedChildHandle,
    profile::prepare_profile,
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
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Weak,
    },
    time::Duration,
};
use tokio::{
    sync::{broadcast, Mutex, OwnedSemaphorePermit, RwLock, RwLockWriteGuard, Semaphore},
    time::{sleep, timeout, Instant},
};
use tokio_util::sync::CancellationToken;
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

// Busy engines can defer eviction, but can never exhaust unbounded resources.
const BUSY_HEADROOM: usize = 2;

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
    startups: RwLock<()>,
    eviction: Mutex<()>,
    shutdown: CancellationToken,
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

fn program_run_idle(item: &Value) -> bool {
    item["state"].as_str().is_some_and(|s| {
        matches!(
            s.to_ascii_lowercase().as_str(),
            "finished"
                | "completed"
                | "failed"
                | "canceled"
                | "cancelled"
                | "timed_out"
                | "aborted"
        )
    })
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
            permits: Arc::new(Semaphore::new(max + BUSY_HEADROOM)),
            client,
            sse_registry,
            slots: Mutex::default(),
            locks: Mutex::default(),
            active_instance_id: Arc::default(),
            lifecycle: RwLock::default(),
            startups: RwLock::default(),
            eviction: Mutex::default(),
            shutdown: CancellationToken::new(),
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

    async fn register(
        &self,
        mut connection: SlotSnapshot,
        ownership: SidecarOwnership,
    ) -> SlotSnapshot {
        let id = connection.instance_id.clone();
        connection.epoch = self.next_epoch.fetch_add(1, Ordering::Relaxed);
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
        connection
    }

    // External engines can become ready while we wait for capacity. Never patch
    // their service.json, take a permit for them, or reject them as over capacity.
    async fn try_attach(&self, ws: &Path) -> DesktopResult<Option<SlotSnapshot>> {
        if self.shutdown.is_cancelled() {
            return Err(DesktopError::cancelled("Shutdown during startup"));
        }
        let doc = discover_if_present(ws)?;
        let ready = crate::profile::validate_external_profile_read_only(ws)?;
        if let Some(doc) = doc.filter(|_| ready) {
            if let Some(slot) = self.probe(ws, doc, SidecarMode::AttachedExternal).await {
                let slot = self
                    .register(slot, SidecarOwnership::AttachedExternal)
                    .await;
                self.notify(&slot, "ready", None).await;
                return Ok(Some(slot));
            }
        }
        Ok(None)
    }

    async fn start(
        &self,
        ws: &Path,
        profile: &Path,
        permit: OwnedSemaphorePermit,
    ) -> DesktopResult<(SlotSnapshot, SidecarOwnership)> {
        if let Some(slot) = self.external(ws).await? {
            return Ok((slot, SidecarOwnership::AttachedExternal));
        }
        let mut child = ManagedChildHandle::spawn(&self.bin, profile, permit).await?;
        let pid = child.child.id().unwrap();
        let startup = timeout(Duration::from_secs(15), async {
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
        });
        let ready = tokio::select! {
            biased;
            _ = self.shutdown.cancelled() => Ok(Err(DesktopError::cancelled("Shutdown during startup"))),
            ready = startup => ready,
        };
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
            tokio::select! {
                _ = self.shutdown.cancelled() => return Err(DesktopError::cancelled("Shutdown during attach")),
                result = timeout(Duration::from_secs(3), retry) => {
                    if let Ok(attached) = result {
                        return attached;
                    }
                }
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
        if self.shutdown.is_cancelled() {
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
            let slot = self
                .external(&ws)
                .await?
                .ok_or_else(|| DesktopError::unavailable("External workspace is offline"))?;
            self.sse_registry.cancel_for_instance(&id);
            let slot = self
                .register(slot, SidecarOwnership::AttachedExternal)
                .await;
            self.notify(&slot, "ready", None).await;
            return Ok(slot);
        }
        if let Some(existing) = existing {
            if existing.mode == SidecarMode::AttachedExternal {
                crate::profile::validate_existing_profile(&ws)?;
            } else {
                prepare_profile(&ws, &self.bin, &self.shutdown).await?;
            }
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
        // Keep normal launches parallel. At capacity, wait for in-flight
        // launches to publish their slots before looking for idle candidates.
        let launch = self.startups.read().await;
        if let Some(slot) = self.try_attach(&ws).await? {
            return Ok(slot);
        }
        let regular = self
            .permits
            .clone()
            .try_acquire_owned()
            .ok()
            .filter(|_| self.permits.available_permits() >= BUSY_HEADROOM);
        let (launch, permit) = if let Some(permit) = regular {
            (launch, permit)
        } else {
            drop(launch);
            let exclusive = self.startups.write().await;
            if let Some(slot) = self.try_attach(&ws).await? {
                return Ok(slot);
            }
            self.reap_idle_to(self.max - 1).await;
            if let Some(slot) = self.try_attach(&ws).await? {
                return Ok(slot);
            }
            let permit = self
                .permits
                .clone()
                .try_acquire_owned()
                .map_err(|_| DesktopError::busy("All workspace engines are busy"))?;
            (RwLockWriteGuard::downgrade(exclusive), permit)
        };
        // The reservation covers init-profile, serve and publication.
        let profile = prepare_profile(&ws, &self.bin, &self.shutdown).await?;
        let (connection, ownership) = self.start(&ws, &profile, permit).await?;
        let connection = self.register(connection, ownership).await;
        drop(launch);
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
                && programs?["items"].as_array()?.iter().all(program_run_idle),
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
        self.reap_idle_to(self.max).await;
    }
    async fn reap_idle_to(&self, target: usize) {
        let _eviction = self.eviction.lock().await;
        let mut deferred = Vec::new();
        // Probes yield. Refresh the active ID and LRU ordering after each one,
        // and bound retries if a caller keeps touching a candidate.
        for _ in 0..2 * (self.max + BUSY_HEADROOM) {
            let candidate = {
                let slots = self.slots.lock().await;
                let active = self.active_instance_id.read().await;
                let managed = slots
                    .values()
                    .filter(|s| s.connection.mode == SidecarMode::Managed);
                if managed.clone().count() <= target {
                    break;
                }
                managed
                    .filter(|s| {
                        Some(&s.connection.instance_id) != active.as_ref()
                            && !deferred.contains(&s.connection.instance_id)
                    })
                    .min_by_key(|s| s.last_used)
                    .map(|s| (s.last_used, s.connection.clone()))
            };
            let Some((last, snap)) = candidate else { break };
            let id = &snap.instance_id;
            let busy = tokio::select! {
                biased;
                _ = self.shutdown.cancelled() => return,
                busy = self.probe_slot_busy(&snap) => busy,
            };
            if busy {
                deferred.push(id.clone());
                continue;
            }
            let removed = {
                let mut slots = self.slots.lock().await;
                if slots
                    .values()
                    .filter(|s| s.connection.mode == SidecarMode::Managed)
                    .count()
                    <= target
                {
                    break;
                }
                if self.active_instance_id.read().await.as_ref() == Some(id)
                    || self.sse_registry.count(id) != 0
                    || !slots
                        .get(id)
                        .is_some_and(|s| s.last_used == last && s.connection.epoch == snap.epoch)
                {
                    continue;
                }
                slots.remove(id)
            };
            if let Some(slot) = removed {
                self.drain(slot).await;
            }
        }
        // Only published engines contribute to pending evictions.
        if target == self.max {
            let excess = self.summary().await.managed_count.saturating_sub(target);
            for slot in self.slots.lock().await.values_mut() {
                slot.connection.pending_eviction = deferred
                    .iter()
                    .take(excess)
                    .any(|id| *id == slot.connection.instance_id);
            }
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
        self.shutdown.cancel();
        let _life = self.lifecycle.write().await;
        let _eviction = self.eviction.lock().await;
        self.sse_registry.cancel_all();
        let slots = std::mem::take(&mut *self.slots.lock().await);
        futures_util::future::join_all(slots.into_values().map(SidecarSlot::stop)).await;
        *self.active_instance_id.write().await = None;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn program_run_terminal_states_are_idle() {
        for state in [
            "finished",
            "FINISHED",
            "completed",
            "failed",
            "canceled",
            "cancelled",
            "timed_out",
            "aborted",
        ] {
            assert!(
                program_run_idle(&json!({"state": state})),
                "expected terminal state {state} to be idle"
            );
        }
        for state in ["running", "queued", "pending", "executing", "waiting", ""] {
            assert!(
                !program_run_idle(&json!({"state": state})),
                "expected active/unknown state {state} to be busy"
            );
        }
        assert!(!program_run_idle(&json!({})));
    }
}
