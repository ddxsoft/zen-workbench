//! OS ownership, output bounds and shutdown shared by init-profile and serve.
use crate::error::{redact_secrets, DesktopError, DesktopResult};
use std::{path::Path, process::Stdio, sync::Arc, time::Duration};
use tokio::{
    io::AsyncReadExt,
    process::{Child, Command},
    sync::OwnedSemaphorePermit,
    time::timeout,
};
use tokio_util::sync::CancellationToken;
use zeroize::Zeroizing;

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

pub(crate) struct ManagedChildHandle {
    pub(crate) child: Child,
    job: ManagedJobGuard,
    _permit: Option<OwnedSemaphorePermit>,
    stderr: Arc<std::sync::Mutex<Zeroizing<Vec<u8>>>>,
    reader: tokio::task::JoinHandle<()>,
}
impl ManagedChildHandle {
    pub(crate) async fn spawn(
        bin: &Path,
        profile: &Path,
        permit: OwnedSemaphorePermit,
    ) -> DesktopResult<Self> {
        let ws = profile
            .parent()
            .ok_or_else(|| DesktopError::invalid_request("Missing workspace"))?;
        let mut cmd = Self::command(bin, ws)?;
        cmd.arg("serve")
            .arg("--profile-dir")
            .arg(profile)
            .args(["--bind-address", "127.0.0.1:0"]);
        Self::launch(cmd, Some(permit)).await
    }
    fn command(bin: &Path, ws: &Path) -> DesktopResult<Command> {
        if !bin.is_file() {
            return Err(DesktopError::sidecar_missing("Missing zen-personal binary"));
        }
        let mut cmd = Command::new(dunce::canonicalize(bin)?);
        // Environment overrides would silently merge unrelated workspaces.
        cmd.current_dir(ws)
            .env_remove("ZEN_AGENT_DATABASE_URL")
            .env_remove("ZEN_AGENT_WORKSPACE_ROOT");
        Ok(cmd)
    }
    async fn launch(mut cmd: Command, permit: Option<OwnedSemaphorePermit>) -> DesktopResult<Self> {
        cmd.kill_on_drop(true)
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
    pub(crate) fn diagnostic(&self) -> String {
        redact_secrets(&String::from_utf8_lossy(&self.stderr.lock().unwrap()))
    }
    pub(crate) async fn stop(&mut self) {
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

pub(crate) async fn init_profile(
    ws: &Path,
    bin: &Path,
    shutdown: &CancellationToken,
) -> DesktopResult<()> {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(15);
    for flag in [true, false] {
        if shutdown.is_cancelled() {
            return Err(DesktopError::cancelled(
                "Shutdown during profile initialization",
            ));
        }
        let mut cmd = ManagedChildHandle::command(bin, ws)?;
        cmd.arg("init-profile").arg("--root-dir").arg(ws);
        if flag {
            cmd.arg("--enable-local-workbench");
        }
        let mut child = ManagedChildHandle::launch(cmd, None).await?;
        let outcome = tokio::select! {
            biased;
            _ = shutdown.cancelled() => Err(DesktopError::cancelled("Shutdown during profile initialization")),
            _ = tokio::time::sleep_until(deadline) => Err(DesktopError::sidecar_start_timeout("Profile initialization timed out")),
            status = child.child.wait() => status.map_err(DesktopError::from),
        };
        child.stop().await;
        if outcome?.success() {
            return Ok(());
        }
        let diagnostic = child.diagnostic();
        let text = diagnostic.to_ascii_lowercase();
        if flag
            && text.contains("--enable-local-workbench")
            && ["unexpected argument", "unknown", "unrecognized"]
                .iter()
                .any(|s| text.contains(s))
        {
            continue;
        }
        return Err(
            DesktopError::sidecar_exited("Profile initialization failed").details(diagnostic),
        );
    }
    unreachable!()
}
