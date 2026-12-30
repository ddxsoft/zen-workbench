use serde_json::json;
use std::{
    env, fs,
    io::{BufRead, BufReader, Write},
    net::{TcpListener, TcpStream},
    path::{Path, PathBuf},
    time::Duration,
};
use zen_workbench_desktop_lib::state::compute_instance_id;

fn arg(name: &str) -> String {
    env::args().skip_while(|s| s != name).nth(1).unwrap()
}
fn flag(name: &str) -> bool {
    env::var(name).as_deref() == Ok("1")
}
fn init(ws: &Path) {
    if ws.join("stall").exists() {
        fs::write(ws.join("init.pid"), std::process::id().to_string()).unwrap();
        std::thread::sleep(Duration::from_secs(4));
    }
    let profile = ws.join(".zen-agent");
    fs::create_dir_all(&profile).unwrap();
    fs::write(
        profile.join("service.json"),
        json!({"auth":{"mode":"local_dev_single_user"},"bind_address":"127.0.0.1:50051"})
            .to_string(),
    )
    .unwrap();
}
fn main() {
    if env::args().nth(1).as_deref() == Some("init-profile") {
        if env::args().any(|s| s == "--enable-local-workbench") {
            eprintln!("unexpected argument '--enable-local-workbench'");
            std::process::exit(2);
        }
        return init(Path::new(&arg("--root-dir")));
    }
    assert_eq!(env::args().nth(1).as_deref(), Some("serve"));
    let profile = PathBuf::from(arg("--profile-dir"));
    let ws = profile.parent().unwrap();
    if ws.join("stall_serve").exists() {
        fs::write(ws.join("serve.pid"), std::process::id().to_string()).unwrap();
        std::thread::sleep(Duration::from_secs(4));
    }
    if flag("MOCK_CHECK_ISOLATION") {
        assert!(env::var_os("ZEN_AGENT_DATABASE_URL").is_none());
        assert!(env::var_os("ZEN_AGENT_WORKSPACE_ROOT").is_none());
        assert_eq!(
            dunce::canonicalize(env::current_dir().unwrap()).unwrap(),
            profile.parent().unwrap()
        );
    }
    if flag("MOCK_FAIL_PROFILE_IN_USE") || profile.join("mock_locked").exists() {
        fs::write(profile.join("lock_attempt"), "").unwrap();
        eprintln!("profile_in_use");
        std::process::exit(1);
    }
    let grpc = TcpListener::bind(arg("--bind-address")).unwrap();
    let server = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = server.local_addr().unwrap();
    let config: serde_json::Value =
        serde_json::from_slice(&fs::read(profile.join("service.json")).unwrap()).unwrap();
    let origins = &config["local_workbench"]["allowed_origins"];
    let origin = origins
        .as_array()
        .is_some_and(|a| a.iter().any(|v| v == "tauri://localhost"));
    let token = env::var("MOCK_TOKEN")
        .unwrap_or_else(|_| format!("{:032x}{:032x}", uuid_part(), uuid_part()));
    let workspace = compute_instance_id(profile.parent().unwrap());
    let runtime = profile.join("runtime");
    fs::create_dir_all(&runtime).unwrap();
    let mut tmp = tempfile::NamedTempFile::new_in(&runtime).unwrap();
    let document = json!({
        "schema_version": "zen.workbench.runtime/v1",
        "pid": std::process::id(),
        "listen_address": addr.to_string(),
        "base_url": format!("http://{addr}"),
        "static_ui_enabled": false,
        "allowed_origins": origins,
        "bootstrap_token": token,
        "started_at": "2026-12-30T10:00:00Z"
    });
    serde_json::to_writer(&mut tmp, &document).unwrap();
    tmp.persist(runtime.join("workbench.json")).unwrap();
    if flag("MOCK_SIGNAL_READY") {
        println!("ready");
    }
    for stream in server.incoming().flatten() {
        let (profile, token, workspace) = (profile.clone(), token.clone(), workspace.clone());
        let grpc_port = grpc.local_addr().unwrap().port();
        std::thread::spawn(move || {
            let _ = respond(stream, &profile, &token, origin, &workspace, grpc_port);
        });
    }
}
fn uuid_part() -> u128 {
    use std::hash::{BuildHasher, RandomState};
    let random = RandomState::new();
    ((random.hash_one(0) as u128) << 64) | random.hash_one(1) as u128
}
fn respond(
    mut stream: TcpStream,
    profile: &Path,
    token: &str,
    origin: bool,
    workspace: &str,
    grpc: u16,
) -> std::io::Result<()> {
    stream.set_read_timeout(Some(Duration::from_secs(2)))?;
    if profile.join("crash").exists() {
        eprintln!("Bearer private-data");
        std::process::exit(1);
    }
    let mut lines = BufReader::new(&stream).lines();
    let request = lines.next().unwrap_or(Ok(String::new()))?;
    let path = request
        .split_whitespace()
        .nth(1)
        .unwrap_or("")
        .strip_prefix("/api/workbench/v1")
        .unwrap_or("");
    let mut auth = None;
    let mut sent_origin = None;
    for header in lines {
        let line = header?;
        if line.is_empty() {
            break;
        }
        if let Some((key, value)) = line.split_once(':') {
            match key.to_ascii_lowercase().as_str() {
                "authorization" => auth = Some(value.trim().to_owned()),
                "origin" => sent_origin = Some(value.trim().to_owned()),
                _ => {}
            }
        }
    }
    let mut status = "200 OK";
    let mut body = if auth != Some(format!("Bearer {token}")) {
        status = "401 Unauthorized";
        json!({})
    } else if sent_origin.as_deref() != origin.then_some("tauri://localhost") {
        status = "403 Forbidden";
        json!({})
    } else {
        match path.split('?').next().unwrap() {
            "/capabilities" => json!({"workspace_id":workspace,"grpc_port":grpc}),
            "/sessions" => {
                if profile.join("pause_probe").exists() {
                    fs::write(profile.join("probing"), "")?;
                    while profile.join("pause_probe").exists() {
                        std::thread::sleep(Duration::from_millis(5));
                    }
                }
                if profile.join("slow").exists() {
                    std::thread::sleep(Duration::from_secs(2));
                }
                // v0.34.0 includes task lifecycle only on the session detail route.
                json!({"items":[{"session_id":"s1","lifecycle_state":"ACTIVE"}]})
            }
            "/sessions/s1" => {
                let state =
                    fs::read_to_string(profile.join("task")).unwrap_or_else(|_| "COMPLETED".into());
                json!({"session_id":"s1","latest_task_lifecycle_state":state})
            }
            "/sessions/s1/shell-runs" => {
                if flag("MOCK_BUSY_SHELL") || profile.join("busy").exists() {
                    json!({"active":[{"state":"running"}]})
                } else {
                    json!({"active":[]})
                }
            }
            "/programs/runs" => json!({"items":[]}),
            _ => {
                status = "404 Not Found";
                json!({})
            }
        }
    };
    body["schema_version"] = json!("zen.workbench/v1");
    let text = body.to_string();
    write!(
        stream,
        "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{text}",
        text.len()
    )
}
