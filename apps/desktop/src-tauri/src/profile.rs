use crate::{
    error::{DesktopError, DesktopResult},
    state::save_json_atomic,
};
use serde_json::{json, Value};
use std::{
    fs,
    net::{Ipv4Addr, Ipv6Addr, SocketAddr},
    path::{Path, PathBuf},
};

pub fn profile_dir_for_workspace(ws: &Path) -> PathBuf {
    ws.join(".zen-agent")
}
pub fn service_json_path(ws: &Path) -> PathBuf {
    profile_dir_for_workspace(ws).join("service.json")
}

fn resolve_dir(custom: Option<PathBuf>, home: Option<PathBuf>) -> DesktopResult<PathBuf> {
    let path = custom
        .or_else(|| home.map(|h| h.join("ZenWorkspace")))
        .ok_or_else(|| DesktopError::io("Cannot locate home directory"))?;
    fs::create_dir_all(&path)?;
    Ok(path)
}
pub fn resolve_default_workspace_dir() -> DesktopResult<PathBuf> {
    resolve_dir(
        std::env::var_os("ZEN_DESKTOP_DEFAULT_WORKSPACE")
            .filter(|s| !s.is_empty())
            .map(PathBuf::from),
        dirs::home_dir(),
    )
}

pub(crate) fn is_link(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        meta.file_attributes()
            & windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT
            != 0
    }
    #[cfg(unix)]
    {
        meta.file_type().is_symlink()
    }
}

fn check_file(path: &Path, dir: bool) -> DesktopResult<bool> {
    match fs::symlink_metadata(path) {
        Ok(meta) if !is_link(&meta) && (if dir { meta.is_dir() } else { meta.is_file() }) => {
            Ok(true)
        }
        Ok(_) => Err(DesktopError::invalid_service_config(
            "Invalid profile file or linked directory",
        )),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(e.into()),
    }
}

fn check_address(address: Option<&Value>) -> DesktopResult<()> {
    if let Some(value) = address {
        let addr = value.as_str().and_then(|s| s.parse::<SocketAddr>().ok());
        if !addr.is_some_and(|a| a.ip() == Ipv4Addr::LOCALHOST || a.ip() == Ipv6Addr::LOCALHOST) {
            return Err(DesktopError::non_loopback_config(
                "Expected a loopback socket address",
            ));
        }
    }
    Ok(())
}

// serde_json::Value normally keeps the last duplicate key. That could turn
// conflicting security settings into a different, apparently valid profile.
struct UniqueJson(Value);
impl<'de> serde::Deserialize<'de> for UniqueJson {
    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct Visitor;
        impl<'de> serde::de::Visitor<'de> for Visitor {
            type Value = UniqueJson;
            fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                f.write_str("JSON without duplicate fields")
            }
            fn visit_map<A: serde::de::MapAccess<'de>>(
                self,
                mut map: A,
            ) -> Result<UniqueJson, A::Error> {
                let mut object = serde_json::Map::new();
                while let Some(key) = map.next_key::<String>()? {
                    if object.contains_key(&key) {
                        return Err(serde::de::Error::custom("duplicate profile field"));
                    }
                    object.insert(key, map.next_value::<UniqueJson>()?.0);
                }
                Ok(UniqueJson(Value::Object(object)))
            }
            fn visit_seq<A: serde::de::SeqAccess<'de>>(
                self,
                mut seq: A,
            ) -> Result<UniqueJson, A::Error> {
                let mut array = vec![];
                while let Some(item) = seq.next_element::<UniqueJson>()? {
                    array.push(item.0);
                }
                Ok(UniqueJson(Value::Array(array)))
            }
            fn visit_unit<E>(self) -> Result<UniqueJson, E> {
                Ok(UniqueJson(Value::Null))
            }
            fn visit_bool<E>(self, v: bool) -> Result<UniqueJson, E> {
                Ok(UniqueJson(v.into()))
            }
            fn visit_str<E>(self, v: &str) -> Result<UniqueJson, E> {
                Ok(UniqueJson(v.into()))
            }
            fn visit_i64<E>(self, v: i64) -> Result<UniqueJson, E> {
                Ok(UniqueJson(v.into()))
            }
            fn visit_u64<E>(self, v: u64) -> Result<UniqueJson, E> {
                Ok(UniqueJson(v.into()))
            }
            fn visit_f64<E>(self, v: f64) -> Result<UniqueJson, E> {
                Ok(UniqueJson(v.into()))
            }
        }
        d.deserialize_any(Visitor)
    }
}

fn valid_origin(s: &str) -> bool {
    if s.len() > 512 || s.contains('*') || s.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return false;
    }
    let Some((_, authority)) = s.split_once("://") else {
        return false;
    };
    if authority.contains(['/', '\\', '?', '#', '@']) || authority.ends_with(':') {
        return false;
    }
    let Ok(url) = reqwest::Url::parse(s) else {
        return false;
    };
    let Some(host) = url.host_str() else {
        return false;
    };
    if url.port() == Some(0) {
        return false;
    }
    match url.scheme() {
        "http" | "https" => matches!(host, "localhost" | "127.0.0.1" | "[::1]"),
        "app" | "tauri" => {
            !host.is_empty()
                && !host.starts_with('.')
                && !host.ends_with('.')
                && host.bytes().all(|c| {
                    c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, b'-' | b'.')
                })
        }
        _ => false,
    }
}

// Match zen-agent-domain's local_workbench static directory syntax before
// patching a profile. Resolution and filesystem checks belong to the engine.
fn valid_static_dir(raw: &str) -> bool {
    let path = Path::new(raw);
    if raw.is_empty()
        || raw.len() > 512
        || raw.trim() != raw
        || raw.chars().any(char::is_control)
        || raw.starts_with("//")
        || raw.starts_with(r"\\")
        || (!path.is_absolute() && raw.contains(['\\', ':']))
        || path
            .components()
            .any(|c| c == std::path::Component::ParentDir)
    {
        return false;
    }
    // Windows ignores alternate streams and trailing dots/spaces in names.
    let lower = raw.to_ascii_lowercase();
    let mut last = "";
    for part in lower.split(['/', '\\']) {
        let name = part
            .split(':')
            .next()
            .unwrap_or_default()
            .trim_end_matches(['.', ' ']);
        if name.is_empty() {
            continue;
        }
        if matches!(name, ".zen-agent" | ".git" | ".ssh" | ".env") || name.starts_with(".env.") {
            return false;
        }
        last = name;
    }
    !matches!(
        last,
        "id_rsa" | "id_ed25519" | "credentials" | "credentials.json" | "token" | "workbench.json"
    ) && !last.starts_with("secrets.")
        && !last.starts_with(".workbench.json.tmp.")
}

pub(crate) fn validate_external_profile_read_only(ws: &Path) -> DesktopResult<bool> {
    check_file(&profile_dir_for_workspace(ws), true)?;
    check_file(&profile_dir_for_workspace(ws).join("runtime"), true)?;
    let path = service_json_path(ws);
    if !check_file(&path, false)? {
        return Ok(false);
    }
    let inspected = inspect_service_json(&path)?;
    Ok(inspected.external_ready)
}

pub(crate) fn validate_existing_profile(ws: &Path) -> DesktopResult<()> {
    if !validate_external_profile_read_only(ws)? {
        return Err(DesktopError::invalid_service_config(
            "Profile no longer ready",
        ));
    }
    Ok(())
}

pub fn validate_and_prepare_service_json(path: &Path) -> DesktopResult<bool> {
    let Some(doc) = service_patch(path)? else {
        return Ok(false);
    };
    save_json_atomic(path, &doc)?;
    Ok(true)
}

struct InspectedService {
    doc: Value,
    old_block: Value,
    block: Value,
    has_static: bool,
    has_origins: bool,
    external_ready: bool,
}

fn inspect_service_json(path: &Path) -> DesktopResult<InspectedService> {
    let invalid = || {
        DesktopError::invalid_service_config(format!(
            "Invalid service configuration: {}",
            path.display()
        ))
    };
    check_file(path, false)?;
    let UniqueJson(doc) = serde_json::from_slice(&fs::read(path)?).map_err(|_| invalid())?;
    if !doc.is_object() {
        return Err(invalid());
    }
    if doc["auth"]["mode"] != "local_dev_single_user" || !doc["feishu"].is_null() {
        return Err(DesktopError::team_enforced(
            "Workspace requires a local single-user profile without Feishu",
        ));
    }
    check_address(doc.get("bind_address"))?;
    let old_block = doc.get("local_workbench").cloned().unwrap_or(Value::Null);
    let mut block = if old_block.is_null() {
        json!({})
    } else {
        old_block.clone()
    };
    let obj = block.as_object_mut().ok_or_else(invalid)?;
    if obj.keys().any(|k| {
        !matches!(
            k.as_str(),
            "enabled" | "listen_address" | "allowed_origins" | "static_dir" | "max_sse_connections"
        )
    }) {
        return Err(invalid());
    }
    check_address(obj.get("listen_address"))?;
    let explicitly_enabled = match obj.get("enabled") {
        Some(Value::Bool(false)) => {
            return Err(DesktopError::local_workbench_disabled(
                "Local workbench explicitly disabled",
            ))
        }
        Some(Value::Bool(true)) => true,
        None => false,
        _ => return Err(invalid()),
    };
    if obj
        .get("max_sse_connections")
        .is_some_and(|v| !v.as_u64().is_some_and(|n| (1..=16).contains(&n)))
    {
        return Err(invalid());
    }
    let has_static = match obj.get("static_dir") {
        None | Some(Value::Null) => false,
        Some(Value::String(s)) if valid_static_dir(s) => true,
        _ => return Err(invalid()),
    };
    let has_origins = match obj.get("allowed_origins") {
        None => false,
        Some(Value::Array(list))
            if list.len() <= 16 && list.iter().all(|v| v.as_str().is_some_and(valid_origin)) =>
        {
            !list.is_empty()
        }
        _ => return Err(invalid()),
    };
    // External engines in zen-agent v0.34.0 may omit listen_address (defaults in engine).
    let external_ready = explicitly_enabled && (has_static || has_origins);
    Ok(InspectedService {
        doc,
        old_block,
        block,
        has_static,
        has_origins,
        external_ready,
    })
}

fn service_patch(path: &Path) -> DesktopResult<Option<Value>> {
    let mut inspected = inspect_service_json(path)?;
    let obj = inspected.block.as_object_mut().unwrap();
    obj.entry("enabled").or_insert(json!(true));
    obj.entry("listen_address").or_insert(json!("127.0.0.1:0"));
    if !inspected.has_static && !inspected.has_origins {
        obj.insert("allowed_origins".into(), json!(["tauri://localhost"]));
    }
    if inspected.old_block == inspected.block {
        return Ok(None);
    }
    inspected.doc["local_workbench"] = inspected.block;
    Ok(Some(inspected.doc))
}

pub fn ensure_workspace_profile_ready(ws: &Path, bin: &Path) -> DesktopResult<PathBuf> {
    // Both the child cwd and --root-dir must point to the same directory.
    let ws = dunce::canonicalize(ws)?;
    // The pool awaits prepare_profile directly with its shutdown token.
    // Keep the public sync entry point usable even on a Tokio thread.
    let run = || {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()?
            .block_on(prepare_profile(
                &ws,
                bin,
                &tokio_util::sync::CancellationToken::new(),
            ))
    };
    if tokio::runtime::Handle::try_current().is_err() {
        return run();
    }
    std::thread::scope(|scope| {
        std::thread::Builder::new()
            .spawn_scoped(scope, run)?
            .join()
            .map_err(|_| DesktopError::io("Profile initialization thread failed"))?
    })
}
pub(crate) async fn prepare_profile(
    ws: &Path,
    bin: &Path,
    shutdown: &tokio_util::sync::CancellationToken,
) -> DesktopResult<PathBuf> {
    if !ws.is_dir() {
        return Err(DesktopError::invalid_request(
            "Workspace must be a directory",
        ));
    }
    let dir = profile_dir_for_workspace(ws);
    let path = service_json_path(ws);
    check_file(&dir, true)?;
    check_file(&dir.join("runtime"), true)?;
    if !check_file(&path, false)? {
        crate::managed::init_profile(ws, bin, shutdown).await?;
        check_file(&dir, true)?;
        check_file(&dir.join("runtime"), true)?;
    }
    validate_and_prepare_service_json(&path)?;
    Ok(dir)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn conflicting_fields_and_bad_origins_do_not_get_rewritten() {
        let root = tempfile::tempdir().unwrap();
        let file = root.path().join("service.json");
        for cfg in [
            r#"{"auth":{"mode":"team_enforced","mode":"local_dev_single_user"}}"#,
            r#"{"auth":{"mode":"local_dev_single_user"},"local_workbench":{"enabled":false,"enabled":true}}"#,
            r#"{"auth":{"mode":"local_dev_single_user"},"local_workbench":{"allowed_origins":["https://localhost/path"]}}"#,
            r#"{"auth":{"mode":"local_dev_single_user"},"local_workbench":{"allowed_origins":["http://example.com"]}}"#,
        ] {
            fs::write(&file, cfg).unwrap();
            assert_eq!(
                validate_and_prepare_service_json(&file).unwrap_err().code,
                "desktop.invalid_service_config"
            );
            assert_eq!(fs::read_to_string(&file).unwrap(), cfg);
        }
    }
    #[test]
    fn invalid_static_paths_are_rejected_before_patching() {
        let root = tempfile::tempdir().unwrap();
        let file = root.path().join("service.json");
        for path in [
            "../dist",
            "ui/../index",
            "dist ",
            " ui",
            "ui\0dist",
            "//remote/ui",
            r"\\fileserver\dir",
            r"ui\relative",
            "drive:relative",
            ".zen-agent/other",
            "src/.Git./ui",
            ".ssh",
            ".env.dev",
            "ui/credentials.json",
            &"a".repeat(513),
        ] {
            let mut doc = valid();
            doc["local_workbench"] = json!({"static_dir": path});
            let bytes = serde_json::to_vec_pretty(&doc).unwrap();
            fs::write(&file, &bytes).unwrap();
            assert_eq!(
                validate_and_prepare_service_json(&file).unwrap_err().code,
                "desktop.invalid_service_config",
                "unexpected error for {path:?}"
            );
            assert_eq!(fs::read(&file).unwrap(), bytes);
        }
    }
    #[test]
    fn defaults() {
        let root = tempfile::tempdir().unwrap();
        let custom = root.path().join("other");
        assert_eq!(resolve_dir(Some(custom.clone()), None).unwrap(), custom);
        assert!(custom.is_dir());
        let home = resolve_dir(None, Some(root.path().into())).unwrap();
        assert_eq!(home, root.path().join("ZenWorkspace"));
        assert!(home.is_dir());
    }
    fn valid() -> Value {
        json!({"auth":{"mode":"local_dev_single_user"},"feishu":null,"storage":{"provider":[1,"unchanged"]},"semantic_memory":true})
    }
    #[test]
    fn reject_without_overwriting() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("service.json");
        let reject = |text: &str, code: &str| {
            fs::write(&path, text).unwrap();
            assert_eq!(
                validate_and_prepare_service_json(&path).unwrap_err().code,
                code
            );
            assert_eq!(fs::read_to_string(&path).unwrap(), text);
        };
        for text in ["{", "[]", "null"] {
            reject(text, "desktop.invalid_service_config");
        }
        for text in [
            "{}",
            r#"{"auth":{"mode":"team_enforced"}}"#,
            r#"{"auth":{"mode":"unknown_mode"}}"#,
        ] {
            reject(text, "desktop.team_enforced");
        }
        for (patch, code) in [
            (
                json!({"feishu":{"app_id":"cli_x"}}),
                "desktop.team_enforced",
            ),
            (
                json!({"bind_address":"0.0.0.0:50051"}),
                "desktop.non_loopback_config",
            ),
            (
                json!({"bind_address":"192.168.1.5:50051"}),
                "desktop.non_loopback_config",
            ),
            (
                json!({"local_workbench":{"listen_address":"[::]:0"}}),
                "desktop.non_loopback_config",
            ),
            (
                json!({"local_workbench":{"enabled":false}}),
                "desktop.local_workbench_disabled",
            ),
            (
                json!({"local_workbench":{"enabled":"false"}}),
                "desktop.invalid_service_config",
            ),
            (
                json!({"local_workbench":{"allowed_origins":"bad"}}),
                "desktop.invalid_service_config",
            ),
            (
                json!({"local_workbench":{"unexpected":true}}),
                "desktop.invalid_service_config",
            ),
        ] {
            let mut doc = valid();
            doc.as_object_mut()
                .unwrap()
                .extend(patch.as_object().unwrap().clone());
            reject(&doc.to_string(), code);
        }
    }
    #[test]
    fn patch_once() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("service.json");
        for block in [
            None,
            Some(
                json!({"enabled":true,"listen_address":"127.0.0.1:0","allowed_origins":[],"static_dir":null}),
            ),
            Some(json!({})),
        ] {
            let mut doc = valid();
            if let Some(b) = block {
                doc["local_workbench"] = b;
            }
            fs::write(&path, doc.to_string()).unwrap();
            assert!(validate_and_prepare_service_json(&path).unwrap());
            let bytes = fs::read(&path).unwrap();
            let mut result: Value = serde_json::from_slice(&bytes).unwrap();
            let block = result
                .as_object_mut()
                .unwrap()
                .remove("local_workbench")
                .unwrap();
            assert_eq!(result, valid());
            assert_eq!(block["allowed_origins"], json!(["tauri://localhost"]));
            assert_eq!(block["enabled"], true);
            assert_eq!(block["listen_address"], "127.0.0.1:0");
            assert!(!validate_and_prepare_service_json(&path).unwrap());
            assert_eq!(bytes, fs::read(&path).unwrap());
        }
    }
    #[test]
    fn preserve_existing() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("service.json");
        for block in [
            json!({"enabled":true,"listen_address":"127.0.0.1:0","static_dir":"/some/dist"}),
            json!({"enabled":true,"listen_address":"[::1]:0","allowed_origins":["https://localhost"]}),
        ] {
            let mut doc = valid();
            doc["local_workbench"] = block;
            let text = doc.to_string();
            fs::write(&path, &text).unwrap();
            assert!(!validate_and_prepare_service_json(&path).unwrap());
            assert_eq!(fs::read_to_string(&path).unwrap(), text);
        }
    }

    #[test]
    fn external_validation_accepts_omitted_listen_address_without_mutating() {
        let ws = tempfile::tempdir().unwrap();
        let profile = ws.path().join(".zen-agent");
        fs::create_dir_all(&profile).unwrap();
        let service = profile.join("service.json");
        let raw = json!({
            "auth": {"mode": "local_dev_single_user"},
            "local_workbench": {
                "enabled": true,
                "static_dir": "/some/dist"
            }
        })
        .to_string();
        fs::write(&service, &raw).unwrap();
        assert!(validate_external_profile_read_only(ws.path()).unwrap());
        validate_existing_profile(ws.path()).unwrap();
        assert_eq!(fs::read_to_string(&service).unwrap(), raw);

        // Missing local_workbench returns Ok(false) (needs managed patch, not external-ready).
        let unpatched = json!({"auth": {"mode": "local_dev_single_user"}}).to_string();
        fs::write(&service, &unpatched).unwrap();
        assert!(!validate_external_profile_read_only(ws.path()).unwrap());
        assert_eq!(
            validate_existing_profile(ws.path()).unwrap_err().code,
            "desktop.invalid_service_config"
        );
        assert_eq!(fs::read_to_string(&service).unwrap(), unpatched);
    }
}
