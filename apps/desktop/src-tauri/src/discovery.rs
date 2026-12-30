use crate::{
    error::{DesktopError, DesktopResult},
    profile::is_link,
};
use std::{
    fmt,
    fs::{File, OpenOptions},
    io::{self, Read},
    net::SocketAddr,
    path::Path,
};
use zeroize::Zeroizing;
pub const MAX_WORKBENCH_DISCOVERY_BYTES: u64 = 16 * 1024;
pub const WORKBENCH_RUNTIME_SCHEMA_VERSION: &str = "zen.workbench.runtime/v1";

#[derive(serde::Deserialize)]
struct RawWorkbenchRuntimeDocument {
    schema_version: String,
    pid: u32,
    listen_address: SocketAddr,
    #[serde(rename = "base_url")]
    _base_url: String,
    #[serde(rename = "ui_url")]
    _ui_url: Option<String>,
    #[serde(rename = "static_ui_enabled")]
    _static_ui_enabled: bool,
    #[serde(rename = "started_at")]
    _started_at: String,
    #[serde(default)]
    allowed_origins: Vec<String>,
    bootstrap_token: Zeroizing<String>,
}

pub struct WorkbenchDiscovery {
    pub listen_addr: SocketAddr,
    pub pid: u32,
    pub allowed_origins: Vec<String>,
    pub(crate) bootstrap_token: Zeroizing<String>,
}
impl fmt::Debug for WorkbenchDiscovery {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("WorkbenchDiscovery")
            .field("pid", &self.pid)
            .field("listen_addr", &self.listen_addr)
            .field("bootstrap_token", &"[REDACTED]")
            .finish()
    }
}

fn invalid() -> DesktopError {
    DesktopError::discovery_invalid("Invalid or unsafe workbench.json")
}
fn unsafe_entry() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, "Unsafe discovery entry")
}

#[cfg(windows)]
fn open_checked(ws: &Path, delete: bool) -> io::Result<(File, File)> {
    use std::os::windows::fs::OpenOptionsExt;
    use windows_sys::Win32::Storage::FileSystem::*;
    let open_dir = |path: &Path| -> io::Result<File> {
        // Deny rename/delete while descending, and examine the handle, not the target of a junction.
        let f = OpenOptions::new()
            .access_mode(FILE_READ_ATTRIBUTES)
            .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
            .open(path)?;
        let m = f.metadata()?;
        if is_link(&m) || !m.is_dir() {
            return Err(unsafe_entry());
        }
        Ok(f)
    };
    let profile = ws.join(".zen-agent");
    let _parent = open_dir(&profile)?;
    let runtime = profile.join("runtime");
    let dir = open_dir(&runtime)?;
    let mut options = OpenOptions::new();
    options
        .read(true)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
    if delete {
        options
            .access_mode(FILE_GENERIC_READ | DELETE)
            .share_mode(FILE_SHARE_READ);
    }
    let file = options.open(runtime.join("workbench.json"))?;
    check_regular(&file)?;
    Ok((dir, file))
}

#[cfg(unix)]
fn open_checked(ws: &Path, _delete: bool) -> io::Result<(File, File)> {
    use std::os::{
        fd::{AsRawFd, FromRawFd},
        unix::fs::OpenOptionsExt,
    };
    let flags = libc::O_CLOEXEC | libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_RDONLY;
    let root = OpenOptions::new()
        .read(true)
        .custom_flags(flags | libc::O_DIRECTORY)
        .open(ws)?;
    let child = |parent: &File, name: &std::ffi::CStr, extra: i32| -> io::Result<File> {
        // SAFETY: the parent fd and NUL-terminated name are live for the call. Each new fd is owned once.
        let fd = unsafe { libc::openat(parent.as_raw_fd(), name.as_ptr(), flags | extra) };
        if fd < 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(unsafe { File::from_raw_fd(fd) })
    };
    let profile = child(&root, c".zen-agent", libc::O_DIRECTORY)?;
    let dir = child(&profile, c"runtime", libc::O_DIRECTORY)?;
    let file = child(&dir, c"workbench.json", 0)?;
    check_regular(&file)?;
    Ok((dir, file))
}
fn check_regular(file: &File) -> io::Result<()> {
    let meta = file.metadata()?;
    if !meta.is_file() || is_link(&meta) {
        return Err(unsafe_entry());
    }
    Ok(())
}

pub fn open_workbench_json_no_symlink(ws: &Path) -> DesktopResult<File> {
    open_checked(ws, false)
        .map(|(_, file)| file)
        .map_err(|_| invalid())
}
fn parse(file: &File) -> DesktopResult<WorkbenchDiscovery> {
    let mut buf = Zeroizing::new(Vec::with_capacity(
        MAX_WORKBENCH_DISCOVERY_BYTES as usize + 1,
    ));
    file.take(MAX_WORKBENCH_DISCOVERY_BYTES + 1)
        .read_to_end(&mut buf)
        .map_err(|_| invalid())?;
    if buf.len() > MAX_WORKBENCH_DISCOVERY_BYTES as usize {
        return Err(DesktopError::discovery_oversized(
            "workbench.json exceeds 16 KiB",
        ));
    }
    let doc: RawWorkbenchRuntimeDocument = serde_json::from_slice(&buf).map_err(|_| invalid())?;
    if doc.schema_version != WORKBENCH_RUNTIME_SCHEMA_VERSION
        || doc.pid == 0
        || !doc.listen_address.ip().is_loopback()
        || doc.listen_address.port() == 0
        || doc.bootstrap_token.len() != 64
        || !doc.bootstrap_token.bytes().all(|b| b.is_ascii_hexdigit())
    {
        return Err(invalid());
    }
    Ok(WorkbenchDiscovery {
        listen_addr: doc.listen_address,
        pid: doc.pid,
        allowed_origins: doc.allowed_origins,
        bootstrap_token: doc.bootstrap_token,
    })
}
pub fn read_workbench_discovery(ws: &Path) -> DesktopResult<WorkbenchDiscovery> {
    parse(&open_workbench_json_no_symlink(ws)?)
}
pub fn discover_if_present(ws: &Path) -> DesktopResult<Option<WorkbenchDiscovery>> {
    match open_checked(ws, false) {
        Ok((_, file)) => parse(&file).map(Some),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(_) => Err(invalid()),
    }
}
pub fn is_pid_alive(pid: u32) -> bool {
    if pid == 0 {
        return false;
    }
    #[cfg(windows)]
    {
        // SAFETY: process is only queried, and the handle is closed on every successful open.
        use windows_sys::Win32::{Foundation::CloseHandle, System::Threading::*};
        unsafe {
            let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if handle.is_null() {
                return false;
            }
            let mut code = 0;
            let ok = GetExitCodeProcess(handle, &mut code) != 0;
            CloseHandle(handle);
            ok && code == 259
        }
    }
    #[cfg(unix)]
    {
        if pid > i32::MAX as u32 {
            return false;
        }
        // SAFETY: signal zero only tests positive PID existence.
        unsafe {
            libc::kill(pid as i32, 0) == 0
                || io::Error::last_os_error().raw_os_error() == Some(libc::EPERM)
        }
    }
}

pub fn cleanup_stale_workbench_if_pid_matches(ws: &Path, pid: u32) -> bool {
    let Ok((_dir, file)) = open_checked(ws, true) else {
        return false;
    };
    if !parse(&file).is_ok_and(|d| d.pid == pid) {
        return false;
    }
    #[cfg(windows)]
    {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::Storage::FileSystem::*;
        let info = FILE_DISPOSITION_INFO { DeleteFile: 1 };
        // SAFETY: delete on close refers to the exact file whose PID was checked.
        unsafe {
            SetFileInformationByHandle(
                file.as_raw_handle(),
                FileDispositionInfo,
                std::ptr::from_ref(&info).cast(),
                std::mem::size_of_val(&info) as u32,
            ) != 0
        }
    }
    #[cfg(unix)]
    {
        use std::os::{fd::AsRawFd, unix::fs::MetadataExt};
        let Ok(meta) = file.metadata() else {
            return false;
        };
        let name = c"workbench.json";
        // SAFETY: the directory remains open; only unlink a matching non-followed directory entry.
        unsafe {
            let mut current = std::mem::zeroed();
            libc::fstatat(
                _dir.as_raw_fd(),
                name.as_ptr(),
                &mut current,
                libc::AT_SYMLINK_NOFOLLOW,
            ) == 0
                && current.st_dev as u64 == meta.dev()
                && current.st_ino as u64 == meta.ino()
                && libc::unlinkat(_dir.as_raw_fd(), name.as_ptr(), 0) == 0
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};
    use std::{fs, path::PathBuf};
    fn fixture() -> (tempfile::TempDir, PathBuf, Value) {
        let ws = tempfile::tempdir().unwrap();
        let path = ws.path().join(".zen-agent/runtime/workbench.json");
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        let val = json!({
            "schema_version": "zen.workbench.runtime/v1",
            "listen_address": "127.0.0.1:1234",
            "pid": 42,
            "base_url": "http://127.0.0.1:1234",
            "static_ui_enabled": false,
            "allowed_origins": ["tauri://localhost"],
            "bootstrap_token": "aB".repeat(32),
            "started_at": "2026-12-30T00:00:00Z"
        });
        fs::write(&path, val.to_string()).unwrap();
        (ws, path, val)
    }
    #[test]
    fn boundary_and_debug() {
        let (ws, path, val) = fixture();
        let mut text = val.to_string();
        text.extend(std::iter::repeat_n(' ', 16384 - text.len()));
        fs::write(&path, &text).unwrap();
        let d = read_workbench_discovery(ws.path()).unwrap();
        assert!(d.listen_addr.ip().is_loopback());
        assert_eq!(d.allowed_origins, ["tauri://localhost"]);
        assert_eq!(d.bootstrap_token.as_str(), "aB".repeat(32));
        assert!(!format!("{d:?}").contains(&"aB".repeat(32)));
        assert!(format!("{d:?}").contains("[REDACTED]"));
        fs::write(&path, text + " ").unwrap();
        assert_eq!(
            read_workbench_discovery(ws.path()).unwrap_err().code,
            "desktop.discovery_oversized"
        );
    }
    #[test]
    fn invalid_documents() {
        let (ws, path, val) = fixture();
        for (key, v) in [
            ("schema_version", json!("old")),
            ("pid", json!(0)),
            ("listen_address", json!("0.0.0.0:43123")),
            ("listen_address", json!("192.168.1.10:43123")),
            ("listen_address", json!("example.com:43123")),
            ("bootstrap_token", json!("a".repeat(63))),
            ("bootstrap_token", json!("a".repeat(65))),
            ("bootstrap_token", json!("g".repeat(64))),
        ] {
            let mut doc = val.clone();
            doc[key] = v;
            fs::write(&path, doc.to_string()).unwrap();
            assert_eq!(
                read_workbench_discovery(ws.path()).unwrap_err().code,
                "desktop.discovery_invalid"
            );
        }
    }
    #[test]
    fn pid_and_cleanup() {
        assert!(is_pid_alive(std::process::id()));
        assert!(!is_pid_alive(0));
        let mut child = std::process::Command::new(std::env::current_exe().unwrap())
            .arg("--list")
            .stdout(std::process::Stdio::null())
            .spawn()
            .unwrap();
        let pid = child.id();
        child.wait().unwrap();
        assert!(!is_pid_alive(pid));
        let (ws, path, _) = fixture();
        assert!(!cleanup_stale_workbench_if_pid_matches(ws.path(), 41));
        assert!(path.exists());
        assert!(cleanup_stale_workbench_if_pid_matches(ws.path(), 42));
        assert!(!path.exists());
    }
    #[test]
    fn links_rejected_at_every_level() {
        for component in [
            ".zen-agent",
            ".zen-agent/runtime",
            ".zen-agent/runtime/workbench.json",
        ] {
            let (ws, path, _) = fixture();
            let link = ws
                .path()
                .join(Path::new(component).components().collect::<PathBuf>());
            let real = ws.path().join("original");
            fs::rename(&link, &real).unwrap();
            #[cfg(unix)]
            std::os::unix::fs::symlink(&real, &link).unwrap();
            #[cfg(windows)]
            if real.is_dir() {
                assert!(std::process::Command::new("cmd")
                    .args(["/D", "/C", "mklink", "/J"])
                    .arg(&link)
                    .arg(&real)
                    .status()
                    .unwrap()
                    .success());
            } else if let Err(e) = std::os::windows::fs::symlink_file(&real, &link) {
                if e.raw_os_error() == Some(1314) {
                    eprintln!("symlink privilege unavailable");
                    continue;
                }
                panic!("{e}");
            }
            assert_eq!(
                read_workbench_discovery(ws.path()).unwrap_err().code,
                "desktop.discovery_invalid"
            );
            assert!(!cleanup_stale_workbench_if_pid_matches(ws.path(), 42));
            assert!(path.exists());
        }
    }
}
