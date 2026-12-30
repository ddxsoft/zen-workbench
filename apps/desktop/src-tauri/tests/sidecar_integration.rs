#![cfg(feature = "test-mock-sidecar")]
use std::{
    fs,
    path::{Path, PathBuf},
    process::Stdio,
    sync::Arc,
    time::Duration,
};
use tokio::{
    process::{Child, Command},
    time::{sleep, timeout},
};
use zen_workbench_desktop_lib::{
    discovery::{is_pid_alive, read_workbench_discovery},
    sidecar::{SidecarMode, SidecarPool},
    sse::SseRegistry,
};
const BIN: &str = env!("CARGO_BIN_EXE_mock_sidecar");
fn pool() -> SidecarPool {
    SidecarPool::new(BIN.into(), 2, Arc::new(SseRegistry::default())).unwrap()
}
fn ws(root: &Path, n: u8) -> PathBuf {
    let dir = root.join(format!("space {n}"));
    fs::create_dir_all(&dir).unwrap();
    dir
}
fn external_profile(dir: &Path) -> PathBuf {
    let profile = dir.join(".zen-agent");
    fs::create_dir_all(&profile).unwrap();
    let service = serde_json::json!({
        "auth": {"mode": "local_dev_single_user"},
        "local_workbench": {
            "enabled": true, "listen_address": "127.0.0.1:0",
            "static_dir": "/fake", "allowed_origins": []
        }
    });
    fs::write(profile.join("service.json"), service.to_string()).unwrap();
    profile
}
async fn external(dir: &Path) -> Child {
    let profile = external_profile(dir);
    let child = Command::new(BIN)
        .arg("serve")
        .arg("--profile-dir")
        .arg(profile)
        .args(["--bind-address", "127.0.0.1:0"])
        .kill_on_drop(true)
        .stdout(Stdio::null())
        .spawn()
        .unwrap();
    timeout(Duration::from_secs(5), async {
        while read_workbench_discovery(dir).is_err() {
            sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .unwrap();
    child
}
#[tokio::test]
async fn dual_managed_sidecars_start_without_50051_conflict() {
    let root = tempfile::tempdir().unwrap();
    let p = pool();
    let (a, b) = (ws(root.path(), 1), ws(root.path(), 2));
    let (one, two, again) = tokio::join!(
        p.ensure_workspace(&a),
        p.ensure_workspace(&b),
        p.ensure_workspace(&a)
    );
    let (one, two) = (one.unwrap(), two.unwrap());
    assert_eq!(again.unwrap().pid, one.pid);
    assert_ne!(one.listen_addr, two.listen_addr);
    assert_ne!(one.pid, two.pid);
    assert!(!one.workspace_id.is_empty() && !two.workspace_id.is_empty());
    assert_eq!(p.summary().await.managed_count, 2);
    p.shutdown_all().await;
}
#[tokio::test]
async fn attaches_existing_external_process_without_spawning_or_killing() {
    let root = tempfile::tempdir().unwrap();
    let p = pool();
    let mut child = external(root.path()).await;
    let info = p.ensure_workspace(root.path()).await.unwrap();
    assert_eq!(info.mode, SidecarMode::AttachedExternal);
    assert_eq!(Some(info.pid), child.id());
    let s = p.summary().await;
    assert_eq!((s.managed_count, s.external_count), (0, 1));
    p.shutdown_all().await;
    assert!(is_pid_alive(info.pid));
    assert!(read_workbench_discovery(root.path()).is_ok());
    child.kill().await.unwrap();
}
#[tokio::test]
async fn lru_evicts_oldest_idle_managed_slot_at_cap_2() {
    let root = tempfile::tempdir().unwrap();
    let p = pool();
    let a = ws(root.path(), 1);
    let one = p.ensure_workspace(&a).await.unwrap();
    let two = p.ensure_workspace(&ws(root.path(), 2)).await.unwrap();
    let three = p.ensure_workspace(&ws(root.path(), 3)).await.unwrap();
    assert!(!is_pid_alive(one.pid));
    assert!(!a.join(".zen-agent/runtime/workbench.json").exists());
    assert!(is_pid_alive(two.pid) && is_pid_alive(three.pid));
    assert_eq!(p.summary().await.managed_count, 2);
    p.shutdown_all().await;
}
#[tokio::test]
async fn busy_aware_lru_defers_eviction_when_non_active_slot_is_busy() {
    let root = tempfile::tempdir().unwrap();
    let p = pool();
    let a = ws(root.path(), 1);
    let b = ws(root.path(), 2);
    let one = p.ensure_workspace(&a).await.unwrap();
    let two = p.ensure_workspace(&b).await.unwrap();
    let marker = a.join(".zen-agent/busy");
    fs::write(&marker, "").unwrap();
    p.sse_registry.register("stream", &two.instance_id);
    p.ensure_workspace(&ws(root.path(), 3)).await.unwrap();
    assert_eq!(p.summary().await.managed_count, 3);
    assert!(p.snapshot(&one.instance_id).await.unwrap().pending_eviction);
    assert!(is_pid_alive(one.pid) && is_pid_alive(two.pid));
    fs::remove_file(marker).unwrap();
    p.reap_idle().await;
    assert_eq!(p.summary().await.managed_count, 2);
    assert!(!is_pid_alive(one.pid));
    p.shutdown_all().await;
}
#[tokio::test]
async fn slow_probes_do_not_kill_busy_processes() {
    let root = tempfile::tempdir().unwrap();
    let p = pool();
    for n in 1..=2 {
        let a = ws(root.path(), n);
        p.ensure_workspace(&a).await.unwrap();
        fs::write(a.join(".zen-agent/slow"), "").unwrap();
    }
    p.ensure_workspace(&ws(root.path(), 3)).await.unwrap();
    assert_eq!(p.summary().await.managed_count, 3);
    p.shutdown_all().await;
}
#[tokio::test]
async fn profile_in_use_retries_external_discovery() {
    let root = tempfile::tempdir().unwrap();
    let p = pool();
    let profile = external_profile(root.path());
    fs::write(profile.join("mock_locked"), "").unwrap();
    let start = async {
        timeout(Duration::from_secs(5), async {
            while !profile.join("lock_attempt").exists() {
                sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();
        fs::remove_file(profile.join("mock_locked")).unwrap();
        external(root.path()).await
    };
    let (slot, mut child) = tokio::join!(p.ensure_workspace(root.path()), start);
    assert_eq!(slot.unwrap().mode, SidecarMode::AttachedExternal);
    p.shutdown_all().await;
    assert!(child.try_wait().unwrap().is_none());
    child.kill().await.unwrap();
}
#[tokio::test]
async fn shutdown_all_terminates_all_managed_with_zero_orphans_and_cleans_pid_matched_discovery() {
    let root = tempfile::tempdir().unwrap();
    let p = pool();
    let mut children = vec![];
    for n in 1..=2 {
        let dir = ws(root.path(), n);
        let slot = p.ensure_workspace(&dir).await.unwrap();
        children.push((slot.pid, dir));
    }
    p.shutdown_all().await;
    p.shutdown_all().await;
    for (pid, dir) in children {
        assert!(!is_pid_alive(pid));
        assert!(!dir.join(".zen-agent/runtime/workbench.json").exists());
    }
    assert!(p.ensure_workspace(root.path()).await.is_err());
}

#[tokio::test]
async fn detects_crashes_and_restarts_without_stale_discovery() {
    let dir = tempfile::tempdir().unwrap();
    let p = pool();
    let mut events = p.subscribe();
    let slot = p.ensure_workspace(dir.path()).await.unwrap();
    assert_eq!(events.recv().await.unwrap().status, "ready");
    let marker = dir.path().join(".zen-agent/crash");
    fs::write(&marker, "").unwrap();
    assert!(p.probe_slot_busy(&slot).await);
    let event = timeout(Duration::from_secs(3), async {
        loop {
            p.reap_crashed().await;
            if let Ok(event) = events.try_recv() {
                return event;
            }
            sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .unwrap();
    assert_eq!(event.status, "crashed");
    assert!(!serde_json::to_string(&event)
        .unwrap()
        .contains("private-data"));
    assert!(!is_pid_alive(slot.pid));
    fs::remove_file(marker).unwrap();
    let new = p.restart_workspace(dir.path()).await.unwrap();
    assert!(is_pid_alive(new.pid));
    p.shutdown_all().await;
}

#[tokio::test]
async fn staged_personal_smoke_when_enabled() {
    let Some(bin) = std::env::var_os("ZEN_DESKTOP_TEST_PERSONAL_BIN") else {
        return;
    };
    let p = SidecarPool::new(bin.into(), 2, Arc::new(SseRegistry::default())).unwrap();
    let tmp = tempfile::tempdir().unwrap();
    let slot = p.ensure_workspace(tmp.path()).await.unwrap();
    assert!(!slot.workspace_id.is_empty());
    assert!(!p.probe_slot_busy(&slot).await);
    p.shutdown_all().await;
    assert!(!is_pid_alive(slot.pid));
}

// Exit the test host without running destructors. Only the kernel job guard
// can stop the managed process in this scenario.
#[cfg(windows)]
#[tokio::test]
async fn windows_job_closes_on_abrupt_host_exit() {
    const VAR: &str = "ZEN_TEST_JOB_CHILD_ROOT";
    if let Some(path) = std::env::var_os(VAR) {
        let p = pool();
        let slot = p.ensure_workspace(Path::new(&path)).await.unwrap();
        assert!(is_pid_alive(slot.pid));
        std::process::exit(0);
    }
    let root = tempfile::tempdir().unwrap();
    let mut host = Command::new(std::env::current_exe().unwrap());
    host.args(["--exact", "windows_job_closes_on_abrupt_host_exit"])
        .env(VAR, root.path())
        .kill_on_drop(true)
        .stdout(Stdio::null());
    let status = timeout(Duration::from_secs(20), host.status())
        .await
        .unwrap()
        .unwrap();
    assert!(status.success());
    let doc = read_workbench_discovery(root.path()).unwrap();
    timeout(Duration::from_secs(3), async {
        while is_pid_alive(doc.pid) {
            sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("job leaked a child process");
}

#[tokio::test]
async fn busy_hard_cap_blocks_more_engines_until_a_permit_is_reclaimed() {
    let root = tempfile::tempdir().unwrap();
    let p = pool();
    for n in 1..=4 {
        let slot = p.ensure_workspace(&ws(root.path(), n)).await.unwrap();
        p.sse_registry.register(&format!("s{n}"), &slot.instance_id);
    }
    let next = ws(root.path(), 5);
    assert_eq!(
        p.ensure_workspace(&next).await.unwrap_err().code,
        "desktop.busy"
    );
    assert_eq!(p.summary().await.managed_count, 4);
    p.sse_registry.cancel("s1");
    let slot = p.ensure_workspace(&next).await.unwrap();
    assert!(is_pid_alive(slot.pid));
    assert_eq!(p.summary().await.managed_count, 4);
    p.shutdown_all().await;
}

#[tokio::test]
async fn missing_task_state_in_list_requires_session_detail_before_eviction() {
    let root = tempfile::tempdir().unwrap();
    let p = pool();
    let path = ws(root.path(), 1);
    let slot = p.ensure_workspace(&path).await.unwrap();
    let task = path.join(".zen-agent/task");
    for state in [
        "EXECUTING",
        "WAITING_APPROVAL",
        "WAITING_INTERACTION",
        "UNKNOWN",
    ] {
        fs::write(&task, state).unwrap();
        assert!(p.probe_slot_busy(&slot).await, "failed to protect {state}");
    }
    fs::write(&task, "EXECUTING").unwrap();
    let idle = p.ensure_workspace(&ws(root.path(), 2)).await.unwrap();
    p.ensure_workspace(&ws(root.path(), 3)).await.unwrap();
    assert!(is_pid_alive(slot.pid));
    assert!(!is_pid_alive(idle.pid));
    fs::write(task, "COMPLETED").unwrap();
    assert!(!p.probe_slot_busy(&slot).await);
    p.shutdown_all().await;
}

#[tokio::test]
async fn managed_engines_ignore_parent_workspace_overrides() {
    // Isolate environment changes in a subprocess, never mutate parallel tests.
    if std::env::var_os("MOCK_CHECK_ISOLATION").is_some() {
        let root = tempfile::tempdir().unwrap();
        let p = pool();
        p.ensure_workspace(root.path()).await.unwrap();
        p.shutdown_all().await;
        return;
    }
    let status = Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "managed_engines_ignore_parent_workspace_overrides",
        ])
        .env("MOCK_CHECK_ISOLATION", "1")
        .env("ZEN_AGENT_DATABASE_URL", "sqlite://other.db")
        .env("ZEN_AGENT_WORKSPACE_ROOT", "other")
        .kill_on_drop(true)
        .status()
        .await
        .unwrap();
    assert!(status.success());
}

#[tokio::test]
async fn invalid_discovery_blocks_patch_and_cached_reuse() {
    let root = tempfile::tempdir().unwrap();
    let p = pool();
    let profile = external_profile(root.path());
    let path = profile.join("runtime/workbench.json");
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    let raw = r#"{"auth":{"mode":"local_dev_single_user"}}"#;
    let service = profile.join("service.json");
    fs::write(&service, raw).unwrap();
    fs::write(&path, vec![b' '; 16385]).unwrap();
    assert_eq!(
        p.ensure_workspace(root.path()).await.unwrap_err().code,
        "desktop.discovery_oversized"
    );
    assert_eq!(fs::read_to_string(&service).unwrap(), raw);
    fs::remove_file(&path).unwrap();
    p.ensure_workspace(root.path()).await.unwrap();
    fs::write(&path, vec![b' '; 16385]).unwrap();
    assert_eq!(
        p.ensure_workspace(root.path()).await.unwrap_err().code,
        "desktop.discovery_oversized"
    );
    p.shutdown_all().await;
}
