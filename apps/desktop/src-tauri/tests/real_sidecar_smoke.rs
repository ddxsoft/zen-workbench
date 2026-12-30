//! Real desktop IPC checks. Opt in with ZEN_DESKTOP_TEST_PERSONAL_BIN.
use serde_json::{json, Value};
use std::{
    fs,
    net::{SocketAddr, TcpListener},
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tokio::{
    process::Command,
    sync::mpsc,
    time::{sleep, timeout},
};
use zen_workbench_desktop_lib::{
    discovery::{is_pid_alive, read_workbench_discovery},
    ipc::{
        execute_desktop_open_workspace, execute_desktop_switch_workspace,
        execute_workbench_close_sse, execute_workbench_fetch, execute_workbench_open_sse,
        AppRuntime, HttpMethod, WorkbenchFetchRequest, WorkbenchOpenSseRequest,
        WorkspaceReadyPayload,
    },
    sidecar::SidecarMode,
    sse::SseChannelMessage,
    state::DesktopStateStore,
};

const WAIT: Duration = Duration::from_secs(30);

fn personal_bin() -> Option<PathBuf> {
    let Some(value) = std::env::var_os("ZEN_DESKTOP_TEST_PERSONAL_BIN") else {
        eprintln!("Skipped: set ZEN_DESKTOP_TEST_PERSONAL_BIN to exercise zen-personal");
        return None;
    };
    let mut path = PathBuf::from(value);
    // Cargo runs integration tests from src-tauri, even when invoked at the repo root.
    if path.is_relative() && !path.is_file() {
        path = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../..")
            .join(path);
    }
    assert!(path.is_file(), "Missing zen-personal at {}", path.display());
    Some(dunce::canonicalize(path).unwrap())
}

fn runtime(root: &Path, bin: &Path) -> AppRuntime {
    AppRuntime::new(
        bin.to_owned(),
        DesktopStateStore::new(root.join("desktop-state.json")),
    )
    .unwrap()
}

fn workspace(root: &Path, name: &str) -> PathBuf {
    let dir = root.join(name);
    fs::create_dir(&dir).unwrap();
    dunce::canonicalize(dir).unwrap()
}

async fn open(rt: &AppRuntime, dir: &Path) -> WorkspaceReadyPayload {
    execute_desktop_open_workspace(rt, dir.to_str().unwrap().to_owned())
        .await
        .unwrap()
}

async fn fetch(rt: &AppRuntime, id: &str, path: &str, body: Option<Value>, status: u16) -> Value {
    let reply = execute_workbench_fetch(
        rt,
        WorkbenchFetchRequest {
            instance_id: id.into(),
            request_id: format!("{id}:{path}"),
            path: path.into(),
            method: if body.is_some() {
                HttpMethod::POST
            } else {
                HttpMethod::GET
            },
            body,
            headers: None,
        },
    )
    .await
    .unwrap();
    assert_eq!(reply.status, status, "{path}");
    reply.body.expect("JSON response")
}

async fn exercise_workbench(rt: &AppRuntime, info: &WorkspaceReadyPayload) {
    let id = &info.instance_id;
    let caps = fetch(rt, id, "/capabilities", None, 200).await;
    assert_eq!(caps["workspace_id"], info.workspace_id);
    let created = fetch(
        rt,
        id,
        "/sessions",
        Some(json!({"title":"Desktop smoke"})),
        201,
    )
    .await;
    let session = created["session_id"].as_str().unwrap();
    assert!(!session.is_empty());
    let stream_id = format!("smoke-{id}");
    let (tx, mut rx) = mpsc::unbounded_channel();
    execute_workbench_open_sse(
        rt,
        WorkbenchOpenSseRequest {
            instance_id: id.clone(),
            stream_id: stream_id.clone(),
            path: format!("/sessions/{session}/events"),
            last_event_id: None,
        },
        tx,
    )
    .await
    .unwrap();
    assert_eq!(
        timeout(WAIT, rx.recv()).await.unwrap(),
        Some(SseChannelMessage::Open)
    );
    assert_eq!(rt.sse_registry.count(id), 1);
    execute_workbench_close_sse(rt, stream_id).await.unwrap();
    timeout(WAIT, async {
        while let Some(message) = rx.recv().await {
            match message {
                SseChannelMessage::Closed => return,
                SseChannelMessage::Event { .. } => continue,
                other => panic!("Unexpected SSE message during close: {other:?}"),
            }
        }
        panic!("Missing SSE Closed message");
    })
    .await
    .unwrap();
    assert_eq!(rt.sse_registry.count(id), 0);
}

// service.json still contains the default 50051. Inspect the sockets actually
// owned by this child, excluding established connections and other processes.
fn listening_ports(pid: u32) -> Vec<u16> {
    #[cfg(windows)]
    let output = std::process::Command::new("netstat.exe")
        .args(["-ano", "-p", "TCP"])
        .output()
        .unwrap();
    #[cfg(unix)]
    let output = std::process::Command::new("lsof")
        .args([
            "-nP",
            "-a",
            "-p",
            &pid.to_string(),
            "-iTCP",
            "-sTCP:LISTEN",
            "-Fn",
        ])
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "Could not enumerate listeners for {pid}"
    );
    let listeners = String::from_utf8_lossy(&output.stdout);
    listeners
        .lines()
        .filter_map(|line| {
            #[cfg(windows)]
            let local = {
                let columns: Vec<_> = line.split_whitespace().collect();
                if columns.len() != 5
                    || columns[4].parse::<u32>().ok()? != pid
                    || columns[2] != "0.0.0.0:0"
                {
                    return None;
                }
                columns[1]
            };
            #[cfg(unix)]
            let local = line.strip_prefix('n')?;
            let addr = local.parse::<SocketAddr>().ok()?;
            assert!(addr.ip().is_loopback());
            Some(addr.port())
        })
        .collect()
}

#[tokio::test]
async fn real_dual_managed_workspaces_boot_and_serve_rest_and_sse() {
    let Some(bin) = personal_bin() else { return };
    let root = tempfile::tempdir().unwrap();
    let rt = runtime(root.path(), &bin);
    let (a, b) = (
        workspace(root.path(), "space A"),
        workspace(root.path(), "space B"),
    );
    // If the default is already occupied, leave its owner undisturbed.
    let _occupied = TcpListener::bind("127.0.0.1:50051").ok();
    let (one, two) = tokio::join!(open(&rt, &a), open(&rt, &b));
    assert_ne!(one.instance_id, two.instance_id);
    assert_eq!(rt.pool.summary().await.managed_count, 2);
    let mut all = std::collections::HashSet::new();
    for (dir, info) in [(&a, &one), (&b, &two)] {
        assert_eq!(info.mode, SidecarMode::Managed);
        let config: Value =
            serde_json::from_slice(&fs::read(dir.join(".zen-agent/service.json")).unwrap())
                .unwrap();
        let wb = &config["local_workbench"];
        assert_eq!(wb["listen_address"], "127.0.0.1:0");
        assert_eq!(wb["allowed_origins"], json!(["tauri://localhost"]));
        let doc = read_workbench_discovery(dir).unwrap();
        let ports = listening_ports(doc.pid);
        assert_eq!(ports.len(), 2, "expected gRPC and Workbench listeners");
        assert!(ports.contains(&doc.listen_addr.port()));
        for port in ports {
            assert!(port != 0 && port != 50051 && all.insert(port));
        }
    }
    tokio::join!(exercise_workbench(&rt, &one), exercise_workbench(&rt, &two));
    rt.shutdown().await.unwrap();
}

#[tokio::test]
async fn real_lru_cap_2_evicts_third_workspace_cleanly() {
    let Some(bin) = personal_bin() else { return };
    let root = tempfile::tempdir().unwrap();
    let rt = runtime(root.path(), &bin);
    let a = workspace(root.path(), "one");
    let b = workspace(root.path(), "two");
    let c = workspace(root.path(), "three");
    let first = open(&rt, &a).await;
    let old = read_workbench_discovery(&a).unwrap().pid;
    open(&rt, &b).await;
    let second = read_workbench_discovery(&b).unwrap().pid;
    let launch = open(&rt, &c);
    tokio::pin!(launch);
    let mut overlap = false;
    loop {
        tokio::select! {
            _ = &mut launch => break,
            _ = sleep(Duration::from_millis(5)) => {
                if let Ok(starting) = read_workbench_discovery(&c) {
                    overlap |= is_pid_alive(starting.pid) && is_pid_alive(old) && is_pid_alive(second);
                }
            }
        }
    }
    assert!(!overlap, "three idle managed engines ran at once");
    assert!(!is_pid_alive(old));
    assert!(is_pid_alive(second));
    assert!(!a.join(".zen-agent/runtime/workbench.json").exists());
    assert_eq!(rt.pool.summary().await.managed_count, 2);
    let restored = execute_desktop_switch_workspace(&rt, first.instance_id.clone())
        .await
        .unwrap();
    assert_eq!(restored.instance_id, first.instance_id);
    assert_ne!(read_workbench_discovery(&a).unwrap().pid, old);
    assert_eq!(rt.pool.summary().await.managed_count, 2);
    fetch(&rt, &restored.instance_id, "/capabilities", None, 200).await;
    rt.shutdown().await.unwrap();
}

fn external_command(bin: &Path, dir: &Path) -> Command {
    let mut cmd = Command::new(bin);
    cmd.current_dir(dir)
        .env_remove("ZEN_AGENT_DATABASE_URL")
        .env_remove("ZEN_AGENT_WORKSPACE_ROOT")
        .kill_on_drop(true)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    cmd
}

#[tokio::test]
async fn real_external_personal_process_reused_without_origin_403_and_survives_quit() {
    let Some(bin) = personal_bin() else { return };
    let root = tempfile::tempdir().unwrap();
    let rt = runtime(root.path(), &bin);
    let dir = workspace(root.path(), "external");
    let status = timeout(
        WAIT,
        external_command(&bin, &dir)
            .args(["init-profile", "--root-dir"])
            .arg(&dir)
            .status(),
    )
    .await
    .unwrap()
    .unwrap();
    assert!(status.success());
    let profile = dir.join(".zen-agent");
    let path = profile.join("service.json");
    let mut config: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    let assets = workspace(&dir, "static");
    fs::write(assets.join("index.html"), "<main>Personal</main>").unwrap();
    config["local_workbench"] = json!({
        "enabled":true, "listen_address":"127.0.0.1:0", "allowed_origins":[], "static_dir":assets
    });
    let before = serde_json::to_vec_pretty(&config).unwrap();
    fs::write(&path, &before).unwrap();

    let mut external = external_command(&bin, &dir)
        .args(["serve", "--profile-dir"])
        .arg(&profile)
        .args(["--bind-address", "127.0.0.1:0"])
        .spawn()
        .unwrap();
    let pid = external.id().unwrap();
    // Discovery is written before the real service has finished database
    // initialization. Attach only after the unauthenticated static UI responds.
    let http = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(2))
        .build()
        .unwrap();
    let doc = timeout(WAIT, async {
        loop {
            assert!(
                external.try_wait().unwrap().is_none(),
                "External sidecar exited before discovery"
            );
            if let Ok(doc) = read_workbench_discovery(&dir) {
                assert_eq!(doc.pid, pid);
                let url = format!("http://{}/", doc.listen_addr);
                if let Ok(reply) = http.get(url).send().await {
                    assert_eq!(reply.status(), 200);
                    break doc;
                }
            }
            sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .unwrap();
    assert!(doc.allowed_origins.is_empty());
    let info = open(&rt, &dir).await;
    assert_eq!(info.mode, SidecarMode::AttachedExternal);
    assert_eq!(info.sidecar_summary.managed_count, 0);
    assert_eq!(rt.pool.snapshot(&info.instance_id).await.unwrap().pid, pid);
    fetch(&rt, &info.instance_id, "/capabilities", None, 200).await;
    rt.shutdown().await.unwrap();
    assert!(external.try_wait().unwrap().is_none());
    assert_eq!(read_workbench_discovery(&dir).unwrap().pid, pid);
    assert_eq!(fs::read(path).unwrap(), before);
    external.kill().await.unwrap();
}

#[tokio::test]
async fn real_team_enforced_profile_fails_closed_without_mutation() {
    let Some(bin) = personal_bin() else { return };
    let root = tempfile::tempdir().unwrap();
    let rt = runtime(root.path(), &bin);
    for (name, content, expected) in [
        (
            "team",
            r#"{"auth":{"mode":"team_enforced"}}"#,
            "desktop.team_enforced",
        ),
        (
            "feishu",
            r#"{"auth":{"mode":"local_dev_single_user"},"feishu":{}}"#,
            "desktop.team_enforced",
        ),
        ("invalid", "{", "desktop.invalid_service_config"),
    ] {
        let dir = workspace(root.path(), name);
        let profile = workspace(&dir, ".zen-agent");
        let path = profile.join("service.json");
        fs::write(&path, content).unwrap();
        let result = execute_desktop_open_workspace(&rt, dir.to_str().unwrap().to_owned()).await;
        assert_eq!(
            result.err().expect("unexpectedly opened profile").code,
            expected
        );
        assert_eq!(fs::read(&path).unwrap(), content.as_bytes());
        assert_eq!(rt.pool.summary().await.managed_count, 0);
        assert!(!profile.join("runtime/workbench.json").exists());
    }
    rt.shutdown().await.unwrap();
}

#[tokio::test]
async fn real_shutdown_leaves_zero_orphan_processes() {
    let Some(bin) = personal_bin() else { return };
    let root = tempfile::tempdir().unwrap();
    let rt = runtime(root.path(), &bin);
    let mut engines = Vec::new();
    for name in ["first", "second"] {
        let dir = workspace(root.path(), name);
        let info = open(&rt, &dir).await;
        assert_eq!(info.mode, SidecarMode::Managed);
        let pid = read_workbench_discovery(&dir).unwrap().pid;
        assert!(is_pid_alive(pid));
        engines.push((pid, dir.join(".zen-agent/runtime/workbench.json")));
    }
    timeout(WAIT, rt.shutdown()).await.unwrap().unwrap();
    for (pid, discovery) in engines {
        assert!(!is_pid_alive(pid), "Leaked managed process {pid}");
        assert!(!discovery.exists(), "Stale discovery after shutdown");
    }
    assert_eq!(rt.pool.summary().await.managed_count, 0);
}
