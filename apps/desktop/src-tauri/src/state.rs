use crate::error::{DesktopError, DesktopResult};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
};

pub const DESKTOP_STATE_SCHEMA_VERSION: &str = "zen.desktop.state/v1";
pub const MAX_RECENT_WORKSPACES: usize = 12;
pub const MIN_MANAGED_SIDECARS: usize = 1;
pub const DEFAULT_MANAGED_SIDECARS: usize = 2;
pub const MAX_MANAGED_SIDECARS: usize = 4;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct RecentWorkspaceRecord {
    pub instance_id: String,
    pub path: String,
    pub label: String,
    pub last_opened_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct DesktopPreferences {
    #[serde(default = "default_close_to_tray")]
    pub close_to_tray: bool,
    #[serde(default = "default_max_managed_sidecars")]
    pub max_managed_sidecars: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct DesktopState {
    pub schema_version: String,
    pub last_workspace_path: Option<String>,
    #[serde(default)]
    pub recent_workspaces: Vec<RecentWorkspaceRecord>,
    #[serde(default)]
    pub preferences: DesktopPreferences,
}

fn default_close_to_tray() -> bool {
    true
}
fn default_max_managed_sidecars() -> usize {
    DEFAULT_MANAGED_SIDECARS
}
impl Default for DesktopPreferences {
    fn default() -> Self {
        Self {
            close_to_tray: true,
            max_managed_sidecars: DEFAULT_MANAGED_SIDECARS,
        }
    }
}
impl Default for DesktopState {
    fn default() -> Self {
        Self {
            schema_version: DESKTOP_STATE_SCHEMA_VERSION.into(),
            last_workspace_path: None,
            recent_workspaces: vec![],
            preferences: DesktopPreferences::default(),
        }
    }
}

pub fn compute_instance_id(path: &Path) -> String {
    let normalized = path.components().collect::<PathBuf>();
    let name = normalized.to_string_lossy();
    #[cfg(windows)]
    let name = name.trim_start_matches(r"\\?\").to_ascii_lowercase();
    let hash = Sha256::digest(name.as_bytes());
    format!(
        "ws_{:016x}",
        u64::from_be_bytes(hash[..8].try_into().unwrap())
    )
}

pub fn workspace_label(path: &Path) -> String {
    path.file_name()
        .unwrap_or(path.as_os_str())
        .to_string_lossy()
        .into_owned()
}

impl DesktopState {
    pub fn record_workspace_opened(&mut self, path: &Path) {
        let instance_id = compute_instance_id(path);
        self.recent_workspaces
            .retain(|r| r.instance_id != instance_id);
        let record = RecentWorkspaceRecord {
            instance_id,
            path: path.to_string_lossy().into_owned(),
            label: workspace_label(path),
            last_opened_at: Utc::now().to_rfc3339(),
        };
        self.last_workspace_path = Some(record.path.clone());
        self.recent_workspaces.insert(0, record);
        self.recent_workspaces.truncate(MAX_RECENT_WORKSPACES);
    }
    pub fn remove_recent_workspace(&mut self, id: &str) {
        self.recent_workspaces.retain(|r| r.instance_id != id);
        if self
            .last_workspace_path
            .as_ref()
            .is_some_and(|p| compute_instance_id(Path::new(p)) == id)
        {
            self.last_workspace_path = self.recent_workspaces.first().map(|r| r.path.clone());
        }
    }
}

pub(crate) fn save_json_atomic(path: &Path, value: &impl Serialize) -> DesktopResult<()> {
    let parent = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    fs::create_dir_all(parent)?;
    let mut file = tempfile::NamedTempFile::new_in(parent)?;
    serde_json::to_writer_pretty(&mut file, value).map_err(|e| DesktopError::io(e.to_string()))?;
    file.write_all(b"\n")?;
    file.as_file().sync_all()?;
    file.persist(path).map_err(|e| e.error)?;
    Ok(())
}

pub struct DesktopStateStore {
    path: PathBuf,
}
impl DesktopStateStore {
    pub fn new(path: PathBuf) -> Self {
        Self { path }
    }
    pub fn save_atomic(&self, state: &DesktopState) -> DesktopResult<()> {
        save_json_atomic(&self.path, state)
    }
    pub fn load_or_default(&self) -> DesktopResult<DesktopState> {
        let bytes = match fs::read(&self.path) {
            Ok(v) => v,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                return Ok(DesktopState::default())
            }
            Err(e) => return Err(e.into()),
        };
        if let Ok(mut state) = serde_json::from_slice::<DesktopState>(&bytes) {
            if state.schema_version == DESKTOP_STATE_SCHEMA_VERSION {
                let max = &mut state.preferences.max_managed_sidecars;
                *max = (*max).clamp(MIN_MANAGED_SIDECARS, MAX_MANAGED_SIDECARS);
                state.recent_workspaces.truncate(MAX_RECENT_WORKSPACES);
                return Ok(state);
            }
        }
        let mut backup = self.path.as_os_str().to_owned();
        backup.push(format!(".corrupt.{}", Utc::now().timestamp_micros()));
        fs::rename(&self.path, backup)?;
        Ok(DesktopState::default())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn identifiers() {
        let id = compute_instance_id(Path::new("abc"));
        assert_eq!(id, "ws_ba7816bf8f01cfea");
        assert_eq!(id, compute_instance_id(Path::new("abc/")));
        #[cfg(windows)]
        assert_eq!(
            compute_instance_id(Path::new(r"C:\Users\Zen\")),
            compute_instance_id(Path::new(r"c:\users\zen"))
        );
    }
    #[test]
    fn persistence_and_recovery() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("desktop-state.json");
        let store = DesktopStateStore::new(path.clone());
        let mut state = store.load_or_default().unwrap();
        assert!(state.preferences.close_to_tray && state.recent_workspaces.is_empty());
        assert_eq!(state.preferences.max_managed_sidecars, 2);
        for (n, want) in [(0, 1), (3, 3), (99, 4)] {
            state.preferences.max_managed_sidecars = n;
            state.record_workspace_opened(tmp.path());
            store.save_atomic(&state).unwrap();
            state.preferences.max_managed_sidecars = want;
            assert_eq!(store.load_or_default().unwrap(), state);
        }
        assert_eq!(fs::read_dir(tmp.path()).unwrap().count(), 1);
        fs::write(&path, b"{bad").unwrap();
        assert_eq!(store.load_or_default().unwrap(), DesktopState::default());
        assert!(!path.exists());
        assert!(fs::read_dir(tmp.path())
            .unwrap()
            .next()
            .unwrap()
            .unwrap()
            .file_name()
            .to_string_lossy()
            .starts_with("desktop-state.json.corrupt."));
    }
    #[test]
    fn recents() {
        let mut s = DesktopState::default();
        for n in 0..14 {
            s.record_workspace_opened(Path::new(&format!("ws{n}")));
        }
        s.record_workspace_opened(Path::new("ws8"));
        assert_eq!(s.recent_workspaces.len(), 12);
        assert_eq!(s.last_workspace_path.as_deref(), Some("ws8"));
        assert_eq!(s.recent_workspaces[0].label, "ws8");
        s.remove_recent_workspace(&compute_instance_id(Path::new("ws8")));
        assert_eq!(s.last_workspace_path.as_deref(), Some("ws13"));
        for r in s.recent_workspaces.clone() {
            s.remove_recent_workspace(&r.instance_id);
        }
        assert!(s.last_workspace_path.is_none());
    }
}
