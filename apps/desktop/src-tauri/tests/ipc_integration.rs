#![cfg(feature = "test-mock-sidecar")]
use serde_json::json;
use std::{
    path::Path,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::Duration,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    net::TcpListener,
    sync::mpsc,
    time::timeout,
};
use zen_workbench_desktop_lib::{ipc::*, sse::SseChannelMessage as Msg, state::DesktopStateStore};
const BIN: &str = env!("CARGO_BIN_EXE_mock_sidecar");
fn runtime(root: &Path) -> AppRuntime {
    AppRuntime::new(
        BIN.into(),
        DesktopStateStore::new(root.join("desktop-state.json")),
    )
    .unwrap()
}
struct Server {
    unauthorized: Arc<AtomicBool>,
    requests: mpsc::UnboundedReceiver<String>,
    task: tokio::task::JoinHandle<()>,
}
impl Drop for Server {
    fn drop(&mut self) {
        self.task.abort();
    }
}
async fn server(dir: &Path, secret: &str, origin: bool) -> Server {
    let tcp = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = tcp.local_addr().unwrap();
    let profile = dir.join(".zen-agent");
    std::fs::create_dir_all(profile.join("runtime")).unwrap();
    let origins = if origin {
        vec!["tauri://localhost"]
    } else {
        vec![]
    };
    let service = json!({
        "auth": {"mode": "local_dev_single_user"},
        "local_workbench": {
            "enabled": true,
            "listen_address": "127.0.0.1:0",
            "static_dir": "/fake",
            "allowed_origins": origins
        }
    });
    let discovery = json!({
        "schema_version": "zen.workbench.runtime/v1",
        "pid": std::process::id(),
        "listen_address": addr.to_string(),
        "base_url": format!("http://{addr}"),
        "allowed_origins": origins,
        "bootstrap_token": secret,
        "started_at": "now",
        "static_ui_enabled": false
    });
    std::fs::write(profile.join("service.json"), service.to_string()).unwrap();
    std::fs::write(
        profile.join("runtime/workbench.json"),
        discovery.to_string(),
    )
    .unwrap();
    let unauthorized = Arc::new(AtomicBool::new(false));
    let denied = unauthorized.clone();
    let secret = secret.to_owned();
    let (tx, requests) = mpsc::unbounded_channel();
    let task = tokio::spawn(async move {
        while let Ok((socket, _)) = tcp.accept().await {
            let (tx, secret, denied) = (tx.clone(), secret.clone(), denied.clone());
            tokio::spawn(async move {
                let mut stream = BufReader::new(socket);
                let mut req = String::new();
                while !req.ends_with("\r\n\r\n") {
                    if stream.read_line(&mut req).await.unwrap_or(0) == 0 {
                        return;
                    }
                }
                let path = req
                    .split_whitespace()
                    .nth(1)
                    .unwrap()
                    .strip_prefix("/api/workbench/v1")
                    .unwrap();
                let headers = req.to_ascii_lowercase();
                if path != "/capabilities" {
                    let _ = tx.send(headers.clone());
                }
                let mut status = "200 OK";
                let mut ty = "application/json";
                let mut body =
                    json!({"schema_version":"zen.workbench/v1","workspace_id":"w1"}).to_string();
                if denied.load(Ordering::Acquire)
                    || !headers.contains(&format!("authorization: bearer {secret}\r\n"))
                {
                    status = "401 Unauthorized";
                    body = json!({
                        "schema_version": "zen.workbench.error/v1",
                        "error": "workbench.unauthenticated",
                        "message": "expired",
                        "retryable": false
                    })
                    .to_string();
                } else if origin != headers.contains("\r\norigin: tauri://localhost\r\n") {
                    status = "403 Forbidden";
                } else {
                    match path {
                        "/ambiguous" => {
                            status = "401 Unauthorized";
                            body.clear();
                        }
                        "/large" => body = "x".repeat(MAX_FETCH_RESPONSE_BYTES + 1),
                        "/slow" => {
                            tokio::time::sleep(Duration::from_secs(10)).await;
                        }
                        "/empty" => {
                            status = "204 No Content";
                            body.clear();
                        }
                        "/error" => {
                            status = "502 Bad Gateway";
                            body = "Bearer private".to_string();
                        }
                        "/leak" => body = json!({"data":secret}).to_string(),
                        "/events" | "/live" => {
                            ty = "text/event-stream";
                            body = concat!(
                                "id: 8\ndata: {\"payload\":{\"text\":\"中文\"}}\n\n",
                                "event: WatchCursorOutOfRange\ndata: {}\n\n"
                            )
                            .to_string();
                        }
                        _ => {}
                    }
                }
                let extra = if path == "/live" { 1000 } else { 0 };
                let head = format!(
                    "HTTP/1.1 {status}\r\nContent-Type: {ty}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len() + extra
                );
                let _ = stream.write_all(head.as_bytes()).await;
                if ty == "text/event-stream" {
                    for part in body.as_bytes().chunks(5) {
                        let _ = stream.write_all(part).await;
                        tokio::task::yield_now().await;
                    }
                } else {
                    let _ = stream.write_all(body.as_bytes()).await;
                }
                if extra != 0 {
                    tokio::time::sleep(Duration::from_secs(20)).await;
                }
            });
        }
    });
    Server {
        unauthorized,
        requests,
        task,
    }
}
fn fetch(id: &str, path: &str) -> WorkbenchFetchRequest {
    serde_json::from_value(json!({
        "instance_id": id,
        "request_id": "req",
        "path": path,
        "method": "GET",
        "headers": {
            "Authorization": "forged", "oRiGin": "forged", "HOST": "forged",
            "Cookie": "forged", "X-Test": "ok"
        }
    }))
    .unwrap()
}
fn sse(id: &str, path: &str) -> WorkbenchOpenSseRequest {
    WorkbenchOpenSseRequest {
        instance_id: id.into(),
        stream_id: "stream".into(),
        path: path.into(),
        last_event_id: Some("7".into()),
    }
}
async fn open(rt: &AppRuntime, path: &Path) -> String {
    execute_desktop_open_workspace(rt, path.to_string_lossy().into_owned())
        .await
        .unwrap()
        .instance_id
}
#[tokio::test]
async fn rest_isolates_headers_bounds_and_errors() {
    for origin in [true, false] {
        let root = tempfile::tempdir().unwrap();
        let rt = runtime(root.path());
        let mut backend = server(root.path(), &"a".repeat(64), origin).await;
        let id = open(&rt, root.path()).await;
        let res = execute_workbench_fetch(&rt, fetch(&id, "/sessions?q=.."))
            .await
            .unwrap();
        assert_eq!(res.status, 200);
        let raw = backend.requests.recv().await.unwrap();
        assert!(!raw.contains("forged"));
        assert!(raw.contains("x-test: ok"));
        assert_eq!(raw.contains("\r\norigin:"), origin);
        assert!(raw.contains("/sessions?q=.."));
        assert!(execute_workbench_fetch(&rt, fetch(&id, "/empty"))
            .await
            .unwrap()
            .body
            .is_none());
        assert_eq!(
            execute_workbench_fetch(&rt, fetch(&id, "/error"))
                .await
                .unwrap()
                .raw_error_text
                .unwrap(),
            "Bearer [REDACTED]"
        );
        assert!(execute_workbench_fetch(&rt, fetch(&id, "/large"))
            .await
            .is_err());
        assert!(execute_workbench_fetch(&rt, fetch(&id, "/leak"))
            .await
            .is_err());
        rt.shutdown().await.unwrap();
    }
}
#[tokio::test]
async fn abort_before_and_during_fetch() {
    let root = tempfile::tempdir().unwrap();
    let rt = runtime(root.path());
    let mut backend = server(root.path(), &"a".repeat(64), true).await;
    let id = open(&rt, root.path()).await;
    execute_workbench_abort_fetch(&rt, "req".into())
        .await
        .unwrap();
    assert_eq!(
        execute_workbench_fetch(&rt, fetch(&id, "/slow"))
            .await
            .unwrap_err()
            .code,
        "desktop.cancelled"
    );
    assert!(backend.requests.try_recv().is_err());
    let abort = async {
        backend.requests.recv().await.unwrap();
        execute_workbench_abort_fetch(&rt, "req".into())
            .await
            .unwrap();
    };
    let (res, _) = timeout(Duration::from_secs(2), async {
        tokio::join!(execute_workbench_fetch(&rt, fetch(&id, "/slow")), abort)
    })
    .await
    .unwrap();
    assert_eq!(res.unwrap_err().code, "desktop.cancelled");
    rt.shutdown().await.unwrap();
}

#[tokio::test]
async fn rest_and_sse_refresh_once_and_preserve_cursor() {
    for stream in [false, true] {
        let root = tempfile::tempdir().unwrap();
        let rt = runtime(root.path());
        let mut old = server(root.path(), &"a".repeat(64), false).await;
        let id = open(&rt, root.path()).await;
        let before = rt.pool.snapshot(&id).await.unwrap();
        old.unauthorized.store(true, Ordering::Release);
        let mut new = server(root.path(), &"b".repeat(64), true).await;
        if stream {
            let (tx, mut rx) = mpsc::unbounded_channel();
            execute_workbench_open_sse(&rt, sse(&id, "/events"), tx)
                .await
                .unwrap();
            let frame = async {
                assert_eq!(rx.recv().await, Some(Msg::Open));
                let Some(Msg::Event { event }) = rx.recv().await else {
                    panic!()
                };
                assert_eq!(event["payload"]["text"], "中文");
                assert_eq!(event["sequence_no"], 8);
                let Some(Msg::Event { event }) = rx.recv().await else {
                    panic!()
                };
                assert_eq!(event["event_type"], "WatchCursorOutOfRange");
                assert_eq!(rx.recv().await, Some(Msg::Closed));
            };
            timeout(Duration::from_secs(3), frame).await.unwrap();
            assert!(new
                .requests
                .try_recv()
                .unwrap()
                .contains("last-event-id: 7"));
        } else {
            let mut second = fetch(&id, "/sessions");
            second.request_id = "other".into();
            let (r1, r2) = tokio::join!(
                execute_workbench_fetch(&rt, fetch(&id, "/sessions")),
                execute_workbench_fetch(&rt, second)
            );
            assert_eq!(r1.unwrap().status, 200);
            assert_eq!(r2.unwrap().status, 200);
        }
        assert!(old.requests.try_recv().is_ok());
        let after = rt.pool.snapshot(&id).await.unwrap();
        assert_ne!(before.listen_addr, after.listen_addr);
        assert_eq!(after.epoch, 1);
        rt.shutdown().await.unwrap();
    }
}
#[tokio::test]
async fn close_releases_stream_and_early_close_sends_nothing() {
    let root = tempfile::tempdir().unwrap();
    let rt = runtime(root.path());
    let mut backend = server(root.path(), &"c".repeat(64), true).await;
    let id = open(&rt, root.path()).await;
    execute_workbench_close_sse(&rt, "stream".into())
        .await
        .unwrap();
    let (tx, _rx) = mpsc::unbounded_channel();
    execute_workbench_open_sse(&rt, sse(&id, "/live"), tx)
        .await
        .unwrap();
    assert_eq!(rt.sse_registry.count(&id), 0);
    assert!(backend.requests.try_recv().is_err());
    let (tx, mut rx) = mpsc::unbounded_channel();
    execute_workbench_open_sse(&rt, sse(&id, "/live"), tx)
        .await
        .unwrap();
    assert_eq!(
        timeout(Duration::from_secs(2), rx.recv()).await.unwrap(),
        Some(Msg::Open)
    );
    assert_eq!(rt.sse_registry.count(&id), 1);
    execute_workbench_close_sse(&rt, "stream".into())
        .await
        .unwrap();
    assert_eq!(rt.sse_registry.count(&id), 0);
    timeout(Duration::from_secs(1), async {
        while rx.recv().await.is_some() {}
    })
    .await
    .unwrap();
    rt.shutdown().await.unwrap();
}
#[tokio::test]
async fn desktop_dtos_never_expose_credentials_and_remove_only_records() {
    let root = tempfile::tempdir().unwrap();
    let rt = runtime(root.path());
    let path = root.path().join("external");
    let secret = "f".repeat(64);
    let _backend = server(&path, &secret, true).await;
    let mut events = rt.pool.subscribe();
    let id = open(&rt, &path).await;
    let boot = execute_desktop_bootstrap(&rt).await.unwrap();
    assert_eq!(boot.active_workspace.instance_id, id);
    let other = root.path().join("managed");
    std::fs::create_dir(&other).unwrap();
    let managed = open(&rt, &other).await;
    let restarted = execute_desktop_restart_workspace(&rt, managed.clone())
        .await
        .unwrap();
    assert_eq!(restarted.instance_id, managed);
    let ready = execute_desktop_switch_workspace(&rt, id.clone())
        .await
        .unwrap();
    assert_eq!(ready.recent_workspaces.len(), 2);
    let list = execute_desktop_list_workspaces(&rt).await.unwrap();
    assert_eq!(list.recent_workspaces.len(), 2);
    assert_eq!(list.active_instance_id, Some(id.clone()));
    let event = events.recv().await.unwrap();
    let text = serde_json::to_string(&(boot, ready, list, event)).unwrap();
    assert!(
        !text.contains("bootstrap_token")
            && !text.contains(&secret)
            && !text.contains("listen_addr")
    );
    execute_desktop_remove_recent_workspace(&rt, managed.clone())
        .await
        .unwrap();
    assert!(other.is_dir());
    assert!(rt.pool.snapshot(&managed).await.is_none());
    assert!(execute_desktop_switch_workspace(&rt, managed)
        .await
        .is_err());
    rt.shutdown().await.unwrap();
}

#[tokio::test]
async fn refresh_installs_the_new_process_identity() {
    let root = tempfile::tempdir().unwrap();
    let rt = runtime(root.path());
    let original = server(root.path(), &"a".repeat(64), false).await;
    let id = open(&rt, root.path()).await;
    original.unauthorized.store(true, Ordering::Release);
    let mut replacement = tokio::process::Command::new(BIN)
        .arg("serve")
        .arg("--profile-dir")
        .arg(root.path().join(".zen-agent"))
        .args(["--bind-address", "127.0.0.1:0"])
        .env("MOCK_TOKEN", "b".repeat(64))
        .env("MOCK_SIGNAL_READY", "1")
        .stdout(std::process::Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .unwrap();
    let pid = replacement.id().unwrap();
    // On Windows an open reader can block replacement of workbench.json.
    // Wait for the new process to publish before opening the document.
    let mut lines = BufReader::new(replacement.stdout.take().unwrap()).lines();
    let ready = timeout(Duration::from_secs(4), lines.next_line())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(ready.as_deref(), Some("ready"));
    let doc = zen_workbench_desktop_lib::discovery::read_workbench_discovery(root.path()).unwrap();
    assert_eq!(doc.pid, pid);
    let result = execute_workbench_fetch(&rt, fetch(&id, "/sessions"))
        .await
        .unwrap();
    assert_eq!(result.status, 200);
    assert_eq!(rt.pool.snapshot(&id).await.unwrap().pid, pid);
    rt.shutdown().await.unwrap();
    assert!(replacement.try_wait().unwrap().is_none());
    replacement.kill().await.unwrap();
}

#[tokio::test]
async fn rejected_refresh_preserves_unauthorized_for_both_transports() {
    let root = tempfile::tempdir().unwrap();
    let rt = runtime(root.path());
    let original = server(root.path(), &"a".repeat(64), false).await;
    let id = open(&rt, root.path()).await;
    original.unauthorized.store(true, Ordering::Release);
    let response = execute_workbench_fetch(&rt, fetch(&id, "/sessions"))
        .await
        .unwrap();
    assert_eq!(response.status, 401);
    let (tx, mut rx) = mpsc::unbounded_channel();
    execute_workbench_open_sse(&rt, sse(&id, "/events"), tx)
        .await
        .unwrap();
    let message = timeout(Duration::from_secs(2), rx.recv()).await.unwrap();
    assert_eq!(
        message,
        Some(Msg::Error {
            status: 401,
            code: "workbench.unauthenticated".into(),
            message: "expired".into(),
            retryable: false
        })
    );
    assert_eq!(rt.sse_registry.count(&id), 0);
    rt.shutdown().await.unwrap();
}

#[tokio::test]
async fn refresh_refuses_a_profile_that_changed_security_policy() {
    let root = tempfile::tempdir().unwrap();
    let rt = runtime(root.path());
    let original = server(root.path(), &"a".repeat(64), true).await;
    let id = open(&rt, root.path()).await;
    original.unauthorized.store(true, Ordering::Release);
    let mut replacement = server(root.path(), &"b".repeat(64), true).await;
    let service = root.path().join(".zen-agent/service.json");
    let team = r#"{"auth":{"mode":"team_enforced"}}"#;
    std::fs::write(&service, team).unwrap();
    let result = execute_workbench_fetch(&rt, fetch(&id, "/sessions"))
        .await
        .unwrap();
    assert_eq!(result.status, 401);
    assert!(replacement.requests.try_recv().is_err());
    assert_eq!(std::fs::read_to_string(service).unwrap(), team);
    rt.shutdown().await.unwrap();
}

#[tokio::test]
async fn ambiguous_401_must_not_replay_writes() {
    let root = tempfile::tempdir().unwrap();
    let rt = runtime(root.path());
    let mut backend = server(root.path(), &"a".repeat(64), true).await;
    let id = open(&rt, root.path()).await;
    let mut request = fetch(&id, "/ambiguous");
    request.method = HttpMethod::POST;
    assert_eq!(
        execute_workbench_fetch(&rt, request).await.unwrap().status,
        401
    );
    assert!(backend.requests.try_recv().is_ok());
    assert!(backend.requests.try_recv().is_err(), "duplicate write");
    rt.shutdown().await.unwrap();
}

#[tokio::test]
async fn explicit_external_restart_never_takes_ownership_or_replays_an_old_epoch() {
    let root = tempfile::tempdir().unwrap();
    let rt = runtime(root.path());
    let old = server(root.path(), &"a".repeat(64), true).await;
    let id = open(&rt, root.path()).await;
    let epoch = rt.pool.snapshot(&id).await.unwrap().epoch;
    drop(old);
    std::fs::remove_file(root.path().join(".zen-agent/runtime/workbench.json")).unwrap();
    assert!(execute_desktop_restart_workspace(&rt, id.clone())
        .await
        .is_err());
    assert_eq!(rt.pool.summary().await.managed_count, 0);
    let _new = server(root.path(), &"b".repeat(64), true).await;
    execute_desktop_restart_workspace(&rt, id.clone())
        .await
        .unwrap();
    assert!(rt.pool.refresh_external_slot(&id, epoch).await.is_err());
    rt.shutdown().await.unwrap();
}

#[tokio::test]
async fn busy_removal_retains_the_record_until_retry() {
    let root = tempfile::tempdir().unwrap();
    let rt = runtime(root.path());
    let a = root.path().join("a");
    let b = root.path().join("b");
    std::fs::create_dir(&a).unwrap();
    std::fs::create_dir(&b).unwrap();
    let id = open(&rt, &a).await;
    open(&rt, &b).await;
    rt.sse_registry.register("busy", &id);
    let result = execute_desktop_remove_recent_workspace(&rt, id.clone()).await;
    assert_eq!(result.unwrap_err().code, "desktop.busy");
    assert_eq!(
        execute_desktop_list_workspaces(&rt)
            .await
            .unwrap()
            .recent_workspaces
            .len(),
        2
    );
    rt.sse_registry.cancel("busy");
    execute_desktop_remove_recent_workspace(&rt, id.clone())
        .await
        .unwrap();
    assert!(rt.pool.snapshot(&id).await.is_none());
    rt.shutdown().await.unwrap();
}

#[tokio::test]
async fn shutdown_interrupts_profile_initialization_and_reaps_existing_engines() {
    shutdown_during_start("stall", "init.pid").await;
}

#[tokio::test]
async fn shutdown_interrupts_serve_before_discovery() {
    shutdown_during_start("stall_serve", "serve.pid").await;
}

async fn shutdown_during_start(marker: &str, pid_file: &str) {
    let root = tempfile::tempdir().unwrap();
    let rt = runtime(root.path());
    let running = root.path().join("running");
    let blocked = root.path().join("blocked");
    std::fs::create_dir(&running).unwrap();
    std::fs::create_dir(&blocked).unwrap();
    std::fs::write(blocked.join(marker), "").unwrap();
    let id = open(&rt, &running).await;
    let pid = rt.pool.snapshot(&id).await.unwrap().pid;
    let quit = async {
        let blocked_pid = timeout(Duration::from_secs(5), async {
            loop {
                if let Ok(text) = std::fs::read_to_string(blocked.join(pid_file)) {
                    if let Ok(pid) = text.parse::<u32>() {
                        break pid;
                    }
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();
        timeout(Duration::from_secs(2), rt.shutdown())
            .await
            .expect("shutdown stuck during startup")
            .unwrap();
        for p in [pid, blocked_pid] {
            assert!(!zen_workbench_desktop_lib::discovery::is_pid_alive(p));
        }
    };
    let (res, _) = tokio::join!(
        execute_desktop_open_workspace(&rt, blocked.to_string_lossy().into_owned()),
        quit
    );
    assert_eq!(res.err().unwrap().code, "desktop.cancelled");
    assert_eq!(
        blocked.join(".zen-agent/service.json").exists(),
        marker == "stall_serve"
    );
    assert!(!blocked.join(".zen-agent/runtime/workbench.json").exists());
}

#[tokio::test]
async fn synchronous_profile_api_can_be_called_from_a_runtime() {
    let root = tempfile::tempdir().unwrap();
    let profile = zen_workbench_desktop_lib::profile::ensure_workspace_profile_ready(
        root.path(),
        Path::new(BIN),
    )
    .unwrap();
    assert!(profile.join("service.json").is_file());
}

#[test]
fn relative_profile_root_is_resolved_once() {
    let root = tempfile::tempdir_in(".").unwrap();
    let relative = Path::new(root.path().file_name().unwrap());
    let profile = zen_workbench_desktop_lib::profile::ensure_workspace_profile_ready(
        relative,
        Path::new(BIN),
    )
    .unwrap();
    assert!(profile.join("service.json").is_file());
    assert!(root.path().join(".zen-agent/service.json").is_file());
    assert!(!root.path().join(relative).exists());
}

#[tokio::test]
async fn backend_cancellation_sends_closed_to_stream() {
    let root = tempfile::tempdir().unwrap();
    let rt = runtime(root.path());
    let _backend = server(root.path(), &"d".repeat(64), true).await;
    let id = open(&rt, root.path()).await;
    let (tx, mut rx) = mpsc::unbounded_channel();
    execute_workbench_open_sse(&rt, sse(&id, "/live"), tx)
        .await
        .unwrap();
    assert_eq!(
        timeout(Duration::from_secs(2), rx.recv()).await.unwrap(),
        Some(Msg::Open)
    );
    rt.sse_registry.cancel_for_instance(&id);
    assert_eq!(
        timeout(Duration::from_secs(2), rx.recv()).await.unwrap(),
        Some(Msg::Closed)
    );
    assert_eq!(
        timeout(Duration::from_secs(2), rx.recv()).await.unwrap(),
        None
    );
    assert_eq!(rt.sse_registry.count(&id), 0);
    rt.shutdown().await.unwrap();
}

#[tokio::test]
async fn external_attach_and_refresh_preserve_service_json_without_listen_address() {
    let root = tempfile::tempdir().unwrap();
    let rt = runtime(root.path());
    let old = server(root.path(), &"a".repeat(64), false).await;
    let service = root.path().join(".zen-agent/service.json");
    let raw = json!({
        "auth": {"mode": "local_dev_single_user"},
        "local_workbench": {
            "enabled": true,
            "static_dir": "/fake"
        }
    })
    .to_string();
    std::fs::write(&service, &raw).unwrap();

    let id = open(&rt, root.path()).await;
    assert_eq!(std::fs::read_to_string(&service).unwrap(), raw);

    // 401 refresh + external restart succeed without mutating service.json.
    old.unauthorized.store(true, Ordering::Release);
    let _new = server(root.path(), &"b".repeat(64), false).await;
    std::fs::write(&service, &raw).unwrap();
    let res = execute_workbench_fetch(&rt, fetch(&id, "/sessions"))
        .await
        .unwrap();
    assert_eq!(res.status, 200);
    assert_eq!(std::fs::read_to_string(&service).unwrap(), raw);

    execute_desktop_restart_workspace(&rt, id).await.unwrap();
    assert_eq!(std::fs::read_to_string(&service).unwrap(), raw);
    rt.shutdown().await.unwrap();
}

#[tokio::test]
async fn list_workspaces_does_not_block_during_slow_workspace_startup() {
    let root = tempfile::tempdir().unwrap();
    let rt = runtime(root.path());
    let running = root.path().join("running");
    let blocked = root.path().join("blocked");
    std::fs::create_dir(&running).unwrap();
    std::fs::create_dir(&blocked).unwrap();
    std::fs::write(blocked.join("stall"), "").unwrap();

    open(&rt, &running).await;

    let list_while_starting = async {
        timeout(Duration::from_secs(5), async {
            while !blocked.join("init.pid").exists() {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();
        let listed = timeout(
            Duration::from_millis(300),
            execute_desktop_list_workspaces(&rt),
        )
        .await
        .expect("list_workspaces blocked behind slow startup")
        .unwrap();
        assert_eq!(listed.recent_workspaces.len(), 1);
        rt.shutdown().await.unwrap();
    };

    let (open_res, _) = tokio::join!(
        execute_desktop_open_workspace(&rt, blocked.to_string_lossy().into_owned()),
        list_while_starting
    );
    assert_eq!(open_res.err().unwrap().code, "desktop.cancelled");
}
