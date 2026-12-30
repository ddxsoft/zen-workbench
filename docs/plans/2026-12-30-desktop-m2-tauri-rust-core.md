# Zen Workbench Desktop M2 (Tauri v2 Rust Core Shell) Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Build the complete Tauri v2 Rust native shell in `apps/desktop/src-tauri` — covering fail-closed profile initialization, hardened `workbench.json` discovery, `SidecarPool` (external reuse + Busy-Aware LRU cap 2 + zero-orphan OS lifecycle), zero-token-exposure REST/SSE IPC commands matching M1's `TauriIpcTransport`, system tray, single-instance, and full `cargo test` unit + integration test coverage — with zero modifications to `packages/ui`, `apps/web`, or `zen-agent`.

**Architecture:** `apps/desktop/src-tauri` is structured as a single Tauri v2 crate with pure-Rust testable core modules (`error`, `state`, `profile`, `discovery`, `sse`, `sidecar`, `ipc`) cleanly separated from the thin Tauri application wiring (`tray.rs`, `lib.rs`, `main.rs`). A test-only mock sidecar binary (`tests/support/mock_sidecar.rs`, gated behind the non-default `test-mock-sidecar` Cargo feature) enables real child-process integration tests for `SidecarPool`, Win32 Job Object / Unix `setpgid`, dual-instance dynamic `--bind-address 127.0.0.1:0`, external attach without killing, and HTTP/SSE IPC parity without depending on external builds during CI.

**Tech Stack:** Rust 1.91+ (2021 edition), Tauri v2 (`tray-icon`, `tauri-plugin-dialog`, `tauri-plugin-single-instance`), Tokio 1, `tokio-util` (`CancellationToken`), `reqwest` 0.12 (`no_proxy`, `Policy::none`, streaming), `zeroize` 1 (`derive`, `serde`), `serde`/`serde_json`, `sha2`, `percent-encoding`, `chrono`, `thiserror`, `tracing`, `windows-sys` (Win32 Job Object & Reparse Point), `libc` (Unix `openat`/`O_NOFOLLOW`/`setpgid`/`killpg`).

**Authoritative Inputs:**
- Design Spec (v1.1): [2026-12-30-zen-workbench-desktop-tauri-design.md](../specs/2026-12-30-zen-workbench-desktop-tauri-design.md)
- Completed M1 Transport Contract: [packages/sdk/src/transport/tauri.ts](../../packages/sdk/src/transport/tauri.ts) (`d3b561c` / `ad591a0`)
- Completed M1 Staging Script: [scripts/stage-sidecar.mjs](../../scripts/stage-sidecar.mjs) (`d3b561c`)

---

## 0. Frozen M1↔M2 & M2↔M3 IPC Wire Contracts

### 0.1 M1↔M2 Workbench Transport Commands (Verified Against `packages/sdk/src/transport/tauri.ts`)

| Tauri Command | JS `invoke` Args (Tauri v2 default `camelCase`) | Rust Signature | Return Type |
| --- | --- | --- | --- |
| `workbench_fetch` | `{ request: TauriWorkbenchFetchRequest }` | `async fn workbench_fetch(request: WorkbenchFetchRequest, state: State<'_, AppRuntime>) -> Result<WorkbenchFetchResponse, DesktopError>` | `WorkbenchFetchResponse` |
| `workbench_abort_fetch` | `{ requestId: string }` | `async fn workbench_abort_fetch(request_id: String, state: State<'_, AppRuntime>) -> Result<(), DesktopError>` | `()` |
| `workbench_open_sse` | `{ request: TauriWorkbenchOpenSseRequest, onEvent: Channel }` | `async fn workbench_open_sse(request: WorkbenchOpenSseRequest, on_event: Channel<SseChannelMessage>, state: State<'_, AppRuntime>) -> Result<(), DesktopError>` | `()` (returns immediately after spawning stream task; `Channel` owns stream lifetime) |
| `workbench_close_sse` | `{ streamId: string }` | `async fn workbench_close_sse(stream_id: String, state: State<'_, AppRuntime>) -> Result<(), DesktopError>` | `()` |

### 0.2 Frozen M2↔M3 Desktop Lifecycle Commands & Events (Zero-Token DTOs)

| Tauri Command | JS `invoke` Args | Rust Signature | Return Type |
| --- | --- | --- | --- |
| `desktop_bootstrap` | `{}` | `async fn desktop_bootstrap(state: State<'_, AppRuntime>) -> Result<DesktopBootstrapPayload, DesktopError>` | `DesktopBootstrapPayload` |
| `desktop_open_workspace` | `{ path: string }` | `async fn desktop_open_workspace(path: String, state: State<'_, AppRuntime>) -> Result<WorkspaceReadyPayload, DesktopError>` | `WorkspaceReadyPayload` |
| `desktop_switch_workspace` | `{ instanceId: string }` | `async fn desktop_switch_workspace(instance_id: String, state: State<'_, AppRuntime>) -> Result<WorkspaceReadyPayload, DesktopError>` | `WorkspaceReadyPayload` |
| `desktop_list_workspaces` | `{}` | `async fn desktop_list_workspaces(state: State<'_, AppRuntime>) -> Result<WorkspaceListPayload, DesktopError>` | `WorkspaceListPayload` |
| `desktop_remove_recent_workspace` | `{ instanceId: string }` | `async fn desktop_remove_recent_workspace(instance_id: String, state: State<'_, AppRuntime>) -> Result<(), DesktopError>` | `()` |
| `desktop_restart_workspace` | `{ instanceId: string }` | `async fn desktop_restart_workspace(instance_id: String, state: State<'_, AppRuntime>) -> Result<WorkspaceReadyPayload, DesktopError>` | `WorkspaceReadyPayload` |

- **Structured Error Shape** (`DesktopError` custom `Serialize`):
  `{ code: string, message: string, retryable: boolean, details?: string | null }` (all strings pass through `redact_secrets()` before serialization).
- **Desktop Event** (`desktop://sidecar-status`):
  `{ instance_id: string, mode: "managed" | "attached_external" | "stopped", status: "ready" | "draining" | "crashed" | "stopped", message?: string | null, sidecar_summary: SidecarSummaryDto }`.

### 0.3 M2 Build Preflight Note (`tauri_build::build()`)

`tauri_build::build()` validates at compile time that `tauri.conf.json`'s `frontendDist` (`../dist`), `bundle.icon`, and `bundle.externalBin` (`binaries/zen-personal-<target>[.exe]`) exist on disk. Before running `cargo check` / `cargo test` in M2:
1. Ensure `apps/desktop/dist` directory exists (e.g., `mkdir -p apps/desktop/dist` — `dist/` is gitignored).
2. Stage `zen-personal` via `pnpm stage:sidecar --source local --zen-agent-dir ../zen-agent` (or for pure Rust CI without a `zen-agent` checkout, stage any non-empty stub via `pnpm stage:sidecar --source local --bin <stub> --version test-stub`; `sidecar_integration.rs` always spawns its own `mock_sidecar` binary).

---

### Task 1: Scaffold `apps/desktop/src-tauri` Crate, Tauri v2 Config, Capabilities & `error.rs` Secret Redaction

**Files:**
- Create: `apps/desktop/src-tauri/Cargo.toml`
- Create: `apps/desktop/src-tauri/build.rs`
- Create: `apps/desktop/src-tauri/tauri.conf.json`
- Create: `apps/desktop/src-tauri/capabilities/default.json`
- Create: `apps/desktop/src-tauri/icons/32x32.png`, `128x128.png`, `icon.png`, `icon.ico`, `icon.icns` (valid minimal icons so `tauri_build` passes)
- Create: `apps/desktop/src-tauri/src/error.rs`
- Create: `apps/desktop/src-tauri/src/main.rs`
- Create: `apps/desktop/src-tauri/src/lib.rs`

**Step 1: Create crate manifest, Tauri v2 config, and minimal-privilege capabilities**

Create `apps/desktop/src-tauri/Cargo.toml`:

```toml
[package]
name = "zen-workbench-desktop"
version = "0.34.0"
edition = "2021"
description = "Tauri v2 native desktop shell for Zen Workbench"
publish = false

[lib]
name = "zen_workbench_desktop_lib"
crate-type = ["staticlib", "cdylib", "rlib"]

[[bin]]
name = "zen-workbench-desktop"
path = "src/main.rs"

[[bin]]
name = "mock_sidecar"
path = "tests/support/mock_sidecar.rs"
required-features = ["test-mock-sidecar"]

[features]
default = []
test-mock-sidecar = []

[build-dependencies]
tauri-build = { version = "2", features = [] }

[dependencies]
chrono = { version = "0.4", default-features = false, features = ["clock", "serde"] }
dirs = "6"
futures-util = "0.3"
percent-encoding = "2"
reqwest = { version = "0.12", default-features = false, features = ["json", "stream", "charset", "http2"] }
serde = { version = "1", features = ["derive"] }
serde_json = "1"
sha2 = "0.10"
tauri = { version = "2", features = ["tray-icon"] }
tauri-plugin-dialog = "2"
tauri-plugin-single-instance = "2"
thiserror = "2"
tokio = { version = "1", features = ["rt-multi-thread", "macros", "sync", "time", "process", "net", "io-util"] }
tokio-util = "0.7"
tracing = "0.1"
tracing-subscriber = { version = "0.3", features = ["env-filter"] }
zeroize = { version = "1", features = ["derive", "serde"] }

[target.'cfg(unix)'.dependencies]
libc = "0.2"

[target.'cfg(windows)'.dependencies]
windows-sys = { version = "0.59", features = [
  "Win32_Foundation",
  "Win32_Storage_FileSystem",
  "Win32_System_JobObjects",
  "Win32_System_Threading",
] }

[dev-dependencies]
tempfile = "3"
```

Create `apps/desktop/src-tauri/tauri.conf.json`:

```json
{
  "$schema": "https://schema.tauri.app/config/2",
  "productName": "Zen Workbench",
  "version": "0.34.0",
  "identifier": "ai.zen-agent.workbench",
  "build": {
    "beforeDevCommand": "pnpm --filter @zen-agent/workbench-desktop dev",
    "devUrl": "http://127.0.0.1:5173",
    "beforeBuildCommand": "pnpm stage:sidecar --verify && pnpm --filter @zen-agent/workbench-desktop build",
    "frontendDist": "../dist"
  },
  "app": {
    "windows": [
      {
        "label": "main",
        "title": "Zen Workbench",
        "width": 1280,
        "height": 840,
        "minWidth": 960,
        "minHeight": 640,
        "resizable": true,
        "visible": true
      }
    ],
    "security": {
      "csp": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' ipc: http://ipc.localhost https://ipc.localhost; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
      "devCsp": "default-src 'self'; script-src 'self' 'unsafe-inline' http://127.0.0.1:5173; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' ipc: http://ipc.localhost https://ipc.localhost http://127.0.0.1:5173 ws://127.0.0.1:5173; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"
    }
  },
  "bundle": {
    "active": true,
    "targets": ["nsis", "msi", "dmg", "app"],
    "externalBin": ["binaries/zen-personal"],
    "icon": [
      "icons/32x32.png",
      "icons/128x128.png",
      "icons/icon.icns",
      "icons/icon.ico"
    ]
  }
}
```

Create `apps/desktop/src-tauri/capabilities/default.json` (strict least-privilege, zero `shell:*` / `fs:*` / `http:*`):

```json
{
  "$schema": "../gen/schemas/desktop-schema.json",
  "identifier": "default",
  "description": "Least-privilege capability for Zen Workbench main window",
  "windows": ["main"],
  "permissions": [
    "core:window:allow-show",
    "core:window:allow-hide",
    "core:window:allow-unminimize",
    "core:window:allow-set-focus",
    "core:event:allow-listen",
    "core:event:allow-unlisten",
    "dialog:allow-open"
  ]
}
```

Create `apps/desktop/src-tauri/build.rs`:

```rust
fn main() {
    tauri_build::build()
}
```

**Step 2: Write failing unit tests for `error.rs` (error codes + token redaction)**

Create `apps/desktop/src-tauri/src/error.rs` with `DesktopError`, `DesktopErrorPayload`, `redact_secrets(&str) -> String`, and `#[cfg(test)] mod tests` testing:
1. `redact_secrets` masks `Bearer <anything>` (case-insensitive) and standalone 64-hex token strings with `[REDACTED]` while preserving normal text and shorter hex IDs (like `ws_9f86d081884c7d65` or git short hashes).
2. `DesktopError` serializes to `{ code, message, retryable, details }` with all secrets redacted from both `message` and `details`.
3. Every canonical error code (`desktop.team_enforced`, `desktop.invalid_service_config`, `desktop.local_workbench_disabled`, `desktop.non_loopback_config`, `desktop.sidecar_missing`, `desktop.discovery_invalid`, `desktop.discovery_oversized`, `desktop.sidecar_start_timeout`, `desktop.sidecar_exited`, `desktop.invalid_request`) maps accurately.

Create minimal `apps/desktop/src-tauri/src/lib.rs` (exporting `pub mod error;`) and `src/main.rs` calling `zen_workbench_desktop_lib::run()`, plus generate valid placeholder icons under `apps/desktop/src-tauri/icons/`.

**Step 3: Run tests and verify green**

Run (after preflight staging + `mkdir -p apps/desktop/dist`):
```bash
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --lib error::tests
```
Expected: PASS (all `error::tests` green, `tauri_build::build()` succeeds cleanly).

**Step 4: Commit**

```bash
git add apps/desktop/src-tauri
git commit -m "feat(desktop): scaffold Tauri v2 Rust crate, capabilities, CSP, and DesktopError"
```

---

### Task 2: `state.rs` — `desktop-state.json` Atomic Persistence, Deterministic `instance_id` & Corrupt Fallback

**Files:**
- Create: `apps/desktop/src-tauri/src/state.rs`
- Modify: `apps/desktop/src-tauri/src/lib.rs` (add `pub mod state;`)

**Step 1: Write failing unit tests in `state.rs`**

Cover:
1. `compute_instance_id(path)`:
   - Deterministic `ws_<16-hex>` format;
   - Trailing path separator normalized (`C:\ws` == `C:\ws\`);
   - On Windows, ASCII case-insensitive normalization so `C:\Users\Zen` and `c:\users\zen` produce the same `instance_id`.
2. `DesktopStateStore::load_or_default`:
   - Missing file returns default (`close_to_tray: true`, `max_managed_sidecars: 2`, empty `recent_workspaces`);
   - Valid file loads faithfully; `max_managed_sidecars` is clamped into `[1, 4]` (e.g., `0 -> 1`, `99 -> 4`);
   - Corrupt JSON file is renamed to `desktop-state.json.corrupt.<timestamp>` and falls back to default without returning an error.
3. `record_workspace_opened`:
   - Inserts at front, deduplicates by `instance_id`, updates `last_workspace_path`, caps `recent_workspaces` at 12 entries.
4. `remove_recent_workspace`:
   - Removes target entry; if it was `last_workspace_path`, updates `last_workspace_path` to next most recent (or `None`).
5. `save_atomic`:
   - Writes temp file in same directory, calls `sync_all()`, atomically replaces target file, leaves no lingering `.tmp` files.

**Step 2: Run test to verify failure**

Run: `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --lib state::tests`
Expected: FAIL before implementation.

**Step 3: Implement `state.rs`**

Key structs:
```rust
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
```
Provide `DesktopStateStore::new(state_file_path: PathBuf)` with `load_or_default()`, `save_atomic(&DesktopState)`, `compute_instance_id(&Path) -> String`, and `workspace_label(&Path) -> String`.

**Step 4: Run tests to verify pass**

Run: `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --lib state::tests`
Expected: PASS (all `state::tests` green).

**Step 5: Commit**

```bash
git add apps/desktop/src-tauri/src/state.rs apps/desktop/src-tauri/src/lib.rs
git commit -m "feat(desktop): implement atomic desktop-state.json persistence and instance_id hashing"
```

---

### Task 3: `profile.rs` — Default Workspace Bootstrap, `init-profile`, Idempotent `service.json` Patch & Fail-Closed Validation

**Files:**
- Create: `apps/desktop/src-tauri/src/profile.rs`
- Modify: `apps/desktop/src-tauri/src/lib.rs` (add `pub mod profile;`)

**Step 1: Write failing unit tests in `profile.rs`**

Cover every fail-closed & idempotent rule from Design Spec §4.3:
1. `resolve_default_workspace_dir`: honors `ZEN_DESKTOP_DEFAULT_WORKSPACE` env override, falls back to `<home>/ZenWorkspace`, auto-creates missing directory.
2. `validate_and_prepare_service_json`:
   - Rejects malformed JSON or non-object JSON root with `desktop.invalid_service_config` and leaves original bytes untouched.
   - Rejects missing `auth` object with `desktop.team_enforced` (file untouched).
   - Rejects `auth.mode = "team_enforced"` or `"unknown_mode"` with `desktop.team_enforced` (file untouched).
   - Rejects non-null `feishu` object (`"feishu": { "app_id": "cli_x" }`) with `desktop.team_enforced` (file untouched).
   - Rejects non-loopback `bind_address` (`"0.0.0.0:50051"`, `"192.168.1.5:50051"`) and non-loopback `local_workbench.listen_address` with `desktop.non_loopback_config` (file untouched).
   - Rejects explicit `local_workbench.enabled == false` with `desktop.local_workbench_disabled` (file untouched).
   - Valid `auth.mode = "local_dev_single_user"`, `feishu: null`, missing `local_workbench`: atomically writes `"local_workbench": { "enabled": true, "listen_address": "127.0.0.1:0", "allowed_origins": ["tauri://localhost"] }` while preserving ALL unrelated fields (`provider`, `storage`, `semantic_memory`, etc.) and adding no unknown keys inside `local_workbench` (`#[serde(deny_unknown_fields)]` safe!).
   - Valid `local_workbench` with `enabled: true`, `allowed_origins: []`, `static_dir: null`: idempotently injects `"allowed_origins": ["tauri://localhost"]` (satisfies `zen-agent`'s `validate_local_workbench_profile_syntax`).
   - Valid `local_workbench` with `enabled: true` and existing `static_dir: "/some/dist"` (or existing `allowed_origins`): leaves user config untouched (returns `Patched = false`).

**Step 2: Run test to verify failure**

Run: `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --lib profile::tests`
Expected: FAIL before implementation.

**Step 3: Implement `profile.rs`**

Implement:
- `profile_dir_for_workspace(workspace_dir: &Path) -> PathBuf` returning `workspace_dir.join(".zen-agent")`
- `service_json_path(workspace_dir: &Path) -> PathBuf` returning `workspace_dir.join(".zen-agent").join("service.json")`
- `resolve_default_workspace_dir() -> Result<PathBuf, DesktopError>`
- `validate_and_prepare_service_json(path: &Path) -> Result<bool, DesktopError>` (using atomic temp+sync+rename when patching)
- `ensure_workspace_profile_ready(workspace_dir: &Path, sidecar_bin: &Path) -> Result<PathBuf, DesktopError>`:
  1. Verify `workspace_dir` exists and is a directory;
  2. If `service.json` does not exist: spawn `sidecar_bin init-profile --root-dir <workspace_dir> --enable-local-workbench` (Windows `CREATE_NO_WINDOW`); if non-zero with unrecognized flag, retry `sidecar_bin init-profile --root-dir <workspace_dir>`; fail-closed with redacted stderr if still non-zero;
  3. Call `validate_and_prepare_service_json(&service_json)` to enforce all fail-closed checks and idempotently ensure `local_workbench` is valid.

**Step 4: Run tests to verify pass**

Run: `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --lib profile::tests`
Expected: PASS.

**Step 5: Commit**

```bash
git add apps/desktop/src-tauri/src/profile.rs apps/desktop/src-tauri/src/lib.rs
git commit -m "feat(desktop): add fail-closed profile validator and idempotent service.json bootstrap"
```

---

### Task 4: `discovery.rs` — Hardened `workbench.json` Reader (Parent-Chain No-Symlink, ≤16 KiB, `Zeroizing`) & PID Checks

**Files:**
- Create: `apps/desktop/src-tauri/src/discovery.rs`
- Modify: `apps/desktop/src-tauri/src/lib.rs` (add `pub mod discovery;`)

**Step 1: Write failing unit tests in `discovery.rs`**

Cover every security invariant from Design Spec §5.1:
1. Valid `zen.workbench.runtime/v1` JSON parses cleanly into `WorkbenchDiscovery`:
   - `listen_addr` is loopback `SocketAddr`, `pid > 0`, `allowed_origins` preserved, `bootstrap_token` is 64-hex `Zeroizing<String>`;
   - `format!("{:?}", discovery)` does NOT contain the 64-hex token and contains `[REDACTED]`.
2. Size limit:
   - Exact `16_384` bytes valid JSON succeeds;
   - `16_385` bytes fails with `desktop.discovery_oversized`.
3. Schema & value validation:
   - Wrong `schema_version` -> `desktop.discovery_invalid`;
   - Non-loopback `listen_address` (`0.0.0.0:43123`, `192.168.1.10:43123`, `example.com:43123`) -> `desktop.discovery_invalid`;
   - `pid == 0` -> `desktop.discovery_invalid`;
   - Invalid `bootstrap_token` (63 chars, 65 chars, non-hex `g`) -> `desktop.discovery_invalid`.
4. Symlink / reparse point rejection at EVERY level:
   - Symlinked `workbench.json` -> `desktop.discovery_invalid`;
   - Symlinked `runtime/` directory -> `desktop.discovery_invalid`;
   - Symlinked `.zen-agent/` directory -> `desktop.discovery_invalid`.
   *(On Windows, test directory junction or symlink with fallback skip note only if OS lacks symlink privilege; junction works without admin privileges via `cmd /C mklink /J`!)*
5. `is_pid_alive`: returns `true` for `std::process::id()`, `false` for `0` and an exited child PID.
6. `cleanup_stale_workbench_if_pid_matches`:
   - Deletes `workbench.json` when safely read and `doc.pid == expected_pid`;
   - Does NOT delete when `doc.pid != expected_pid` or when file is a symlink.

**Step 2: Run test to verify failure**

Run: `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --lib discovery::tests`
Expected: FAIL before implementation.

**Step 3: Implement `discovery.rs`**

Key implementation details:
- `pub const MAX_WORKBENCH_DISCOVERY_BYTES: u64 = 16 * 1024;`
- `pub const WORKBENCH_RUNTIME_SCHEMA_VERSION: &str = "zen.workbench.runtime/v1";`
- `open_workbench_json_no_symlink(workspace_dir: &Path) -> Result<File, DesktopError>`:
  - **Unix**: `open` `workspace_dir` -> `openat(dir_fd, ".zen-agent", O_RDONLY | O_DIRECTORY | O_NOFOLLOW)` -> `openat(profile_fd, "runtime", O_RDONLY | O_DIRECTORY | O_NOFOLLOW)` -> `openat(runtime_fd, "workbench.json", O_RDONLY | O_NOFOLLOW)` -> check `file.metadata()?.file_type().is_file()`.
  - **Windows**: verify `GetFileAttributesW` on `.zen-agent` and `.zen-agent\runtime` has `FILE_ATTRIBUTE_DIRECTORY` set and `FILE_ATTRIBUTE_REPARSE_POINT` clear; open `workbench.json` via `OpenOptionsExt::custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)` and verify `FILE_ATTRIBUTE_REPARSE_POINT` is clear and `metadata.file_type().is_file()`.
- Read with `file.take(MAX_WORKBENCH_DISCOVERY_BYTES + 1)` directly into `Zeroizing<Vec<u8>>`; if `buf.len() > MAX_WORKBENCH_DISCOVERY_BYTES as usize` -> return `DesktopError::discovery_oversized(...)`.
- Deserialize directly from `&buf[..]` via `serde_json::from_slice::<RawWorkbenchRuntimeDocument>(&buf)` where `bootstrap_token: Zeroizing<String>` (never touches `serde_json::Value`).
- Manual `fmt::Debug` on `WorkbenchDiscovery` redacting `bootstrap_token`.
- `is_pid_alive(pid: u32) -> bool`:
  - Unix: `libc::kill(pid as i32, 0)` returning `0` or `EPERM`.
  - Windows: `OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid)` + `GetExitCodeProcess` == `STILL_ACTIVE` (259) + `CloseHandle`.

**Step 4: Run tests to verify pass**

Run: `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --lib discovery::tests`
Expected: PASS.

**Step 5: Commit**

```bash
git add apps/desktop/src-tauri/src/discovery.rs apps/desktop/src-tauri/src/lib.rs
git commit -m "feat(desktop): add hardened no-symlink <=16KiB workbench.json discovery reader"
```

---

### Task 5: `sse.rs` — Incremental SSE Parser (`parser.ts` Parity) & `SseRegistry`

**Files:**
- Create: `apps/desktop/src-tauri/src/sse.rs`
- Modify: `apps/desktop/src-tauri/src/lib.rs` (add `pub mod sse;`)

**Step 1: Write failing unit tests in `sse.rs`**

Cover every edge case matching `packages/sdk/src/sse/parser.ts` and Design Spec §5.2:
1. Multi-line `data:` split across arbitrary 5-byte chunks (splitting multi-byte CJK UTF-8 characters mid-codepoint) decodes faithfully with `\n` join.
2. `\r\n` and `\n` line endings both work; `data:` strips at most ONE leading space (`data:  indented` preserves the second space).
3. Comment / `:keepalive` lines produce zero events.
4. `WatchCursorOutOfRange` frame (`event: WatchCursorOutOfRange\ndata: {}\n\n`) normalizes to:
   `{ schema_version: "zen.workbench.events/v1", session_id: "", sequence_no: 0, event_type: "WatchCursorOutOfRange", payload: {}, recorded_at: "" }`.
5. `id:` fallback populates `sequence_no` when JSON omits `sequence_no`; malformed JSON frames are silently skipped without aborting subsequent valid frames.
6. `SseRegistry`:
   - `register(stream_id, instance_id)` returns active `CancellationToken` and tracks count per `instance_id`;
   - `cancel(stream_id)` cancels token and removes registration;
   - **Early-cancel race**: `cancel("s_early")` called BEFORE `register("s_early", "ws_1")` returns an already-cancelled token immediately on `register` and removes `"s_early"` from `early_cancelled` (preventing permit leak when `workbench_close_sse` beats `workbench_open_sse`);
   - `cancel_for_instance("ws_1")` only cancels `ws_1` streams; `cancel_all()` cancels all active streams.

**Step 2: Run test to verify failure**

Run: `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --lib sse::tests`
Expected: FAIL before implementation.

**Step 3: Implement `sse.rs`**

Implement:
- `SseChannelMessage` enum matching M1's exact JSON wire format:
  ```rust
  #[derive(Debug, Clone, Serialize, PartialEq)]
  #[serde(tag = "kind", rename_all = "snake_case")]
  pub enum SseChannelMessage {
      Open,
      Event { event: serde_json::Value },
      Error {
          status: u16,
          code: String,
          message: String,
          retryable: bool,
      },
      Closed,
  }
  ```
- `IncrementalSseParser` struct maintaining a raw `Vec<u8>` UTF-8 carry buffer (`std::str::from_utf8` with `valid_up_to()` handling incomplete trailing multi-byte sequences cleanly!) + line buffer + `event_name` / `event_id` / `data_lines`, exposing `push_bytes(&mut self, chunk: &[u8]) -> Vec<serde_json::Value>` and `finish(&mut self) -> Vec<serde_json::Value>`.
- `SseRegistry` (thread-safe `Mutex` over `active: HashMap<String, ActiveStreamEntry>` + `early_cancelled: HashSet<String>` with bounded cap).

**Step 4: Run tests to verify pass**

Run: `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --lib sse::tests`
Expected: PASS.

**Step 5: Commit**

```bash
git add apps/desktop/src-tauri/src/sse.rs apps/desktop/src-tauri/src/lib.rs
git commit -m "feat(desktop): implement incremental UTF-8 SSE parser and early-cancel SseRegistry"
```

---

### Task 6: `sidecar.rs` — `SidecarPool` & Real-Process `mock_sidecar` Integration Suite

**Files:**
- Create: `apps/desktop/src-tauri/src/sidecar.rs`
- Create: `apps/desktop/src-tauri/tests/support/mock_sidecar.rs`
- Create: `apps/desktop/src-tauri/tests/sidecar_integration.rs`
- Modify: `apps/desktop/src-tauri/src/lib.rs` (add `pub mod sidecar;`)

**Step 1: Build the test-only `mock_sidecar.rs` binary and failing integration tests**

Create `apps/desktop/src-tauri/tests/support/mock_sidecar.rs` (compiled only under `--features test-mock-sidecar`):
- Implements CLI subcommands mirroring `zen-personal v0.34.0`:
  - `init-profile --root-dir <dir>` (creates `<dir>/.zen-agent/service.json` with `"auth": {"mode": "local_dev_single_user"}`, `"bind_address": "127.0.0.1:50051"` — intentionally testing that `SidecarPool` overrides gRPC port!)
  - `serve --profile-dir <dir> --bind-address <addr>`:
    - Actually binds a real TCP listener on `--bind-address` (fails with `AddrInUse` if two processes bind `127.0.0.1:50051`!), proving Task 6 passes `127.0.0.1:0`!
    - Supports env flags for deterministic test scenarios:
      - `MOCK_FAIL_PROFILE_IN_USE=1`: prints `profile_in_use` to stderr and exits 1 (for testing retry-to-external-attach fallback!)
      - `MOCK_BUSY_SHELL=1`: `/sessions` and `/sessions/s1/shell-runs` report an active running shell handle (for testing Busy-Aware LRU protection!)
      - `MOCK_TOKEN=<64-hex>`: deterministic token; otherwise generates random 64-hex token
    - Binds a second real loopback HTTP server on `127.0.0.1:0`, atomically writes `<profile>/runtime/workbench.json` (`zen.workbench.runtime/v1`), serves `/api/workbench/v1/capabilities`, `/api/workbench/v1/sessions`, `/api/workbench/v1/sessions/{id}/shell-runs`, `/api/workbench/v1/programs/runs` with exact `Bearer` + `Origin` validation matching `zen-agent-http`!

Create `apps/desktop/src-tauri/tests/sidecar_integration.rs` with 6 real-process integration tests:
1. `dual_managed_sidecars_start_without_50051_conflict`: boots WS1 & WS2 concurrently; both reach `Ready` with distinct dynamic ports, `managed_count == 2`, `workspace_id` populated from `/capabilities`.
2. `attaches_existing_external_process_without_spawning_or_killing`: pre-starts external `mock_sidecar` (with `static_dir: "/fake"`, empty `allowed_origins`!) on WS_EXT -> `SidecarPool::ensure_workspace` attaches as `AttachedExternal` (`managed_count == 0`, `external_count == 1`, zero 403 Origin error!) -> `shutdown_all()` leaves external PID alive and `workbench.json` intact!
3. `lru_evicts_oldest_idle_managed_slot_at_cap_2`: opens WS1, WS2, then WS3 with `max_managed = 2` -> idle WS1 is terminated and its PID-matched `workbench.json` cleaned up, `managed_count == 2` (WS2 & WS3 alive).
4. `busy_aware_lru_defers_eviction_when_non_active_slot_is_busy`: marks WS1 & WS2 busy (active SSE stream or `MOCK_BUSY_SHELL=1`) -> opening WS3 does NOT kill WS1/WS2, marks LRU slot `pending_eviction = true`, and soft-overflows to `3` safely.
5. `profile_in_use_retries_external_discovery`: when managed spawn exits with `profile_in_use` while an external `mock_sidecar` finishes writing `workbench.json`, `ensure_workspace` attaches cleanly as `AttachedExternal`.
6. `shutdown_all_terminates_all_managed_with_zero_orphans_and_cleans_pid_matched_discovery`: verifies every managed PID exits and its stale `workbench.json` is deleted.

**Step 2: Run integration tests to verify failure**

Run: `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --features test-mock-sidecar --test sidecar_integration`
Expected: FAIL before `sidecar.rs` is implemented.

**Step 3: Implement `sidecar.rs`**

Key components in `apps/desktop/src-tauri/src/sidecar.rs`:
- `SidecarOwnership` (`Managed(ManagedChildHandle)` | `AttachedExternal`)
- `SidecarSlot` (with private `token: Zeroizing<String>`, `epoch: u64`, `allowed_origins: Vec<String>`, `workspace_id: String`, `pending_eviction: bool`, custom redacted `Debug`)
- Shared loopback `reqwest::Client` built with `.no_proxy().redirect(reqwest::redirect::Policy::none())`
- `build_origin_header(allowed_origins: &[String]) -> Option<&'static str>`: returns `Some("tauri://localhost")` iff `allowed_origins.iter().any(|o| o == "tauri://localhost")`, else `None`
- `ManagedJobGuard`:
  - Windows: Win32 Job Object (`CreateJobObjectW` + `SetInformationJobObject(JobObjectExtendedLimitInformation, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE)`) assigning every managed child PID via `AssignProcessToJobObject`; spawns with `CREATE_NO_WINDOW` (`0x0800_0000`)
  - Unix: `CommandExt::pre_exec` calling `libc::setpgid(0, 0)`; graceful `SIGTERM` (`killpg`) with 5s drain timeout before `SIGKILL`
- Bounded 8 KiB redacted stderr ring buffer captured asynchronously per managed child
- Per-workspace singleflight lock map (`HashMap<String, Arc<tokio::sync::Mutex<()>>>`)
- `probe_slot_busy(&self, slot: &SlotSnapshot) -> bool`: 500ms total timeout checking `active_sse_streams > 0`, `GET /sessions?limit=20`, up to 4 concurrent `GET /sessions/{id}/shell-runs`, and `GET /programs/runs?limit=10`; defaults to `true` (busy) on timeout or error!
- `refresh_external_slot(&self, instance_id: &str, seen_epoch: u64) -> Result<SlotConnectionSnapshot, DesktopError>` (per-slot mutex deduplication, updates `listen_addr`, `pid`, `allowed_origins`, `token`, increments `epoch`)
- `shutdown_all(&self)` (idempotent; terminates only `Managed` children + PID-matched `workbench.json` cleanup; skips `AttachedExternal`)

**Step 4: Run integration tests to verify pass**

Run: `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --features test-mock-sidecar --test sidecar_integration`
Expected: PASS (6/6 real-process integration tests green).

**Step 5: Commit**

```bash
git add apps/desktop/src-tauri/src/sidecar.rs apps/desktop/src-tauri/src/lib.rs apps/desktop/src-tauri/tests/support/mock_sidecar.rs apps/desktop/src-tauri/tests/sidecar_integration.rs
git commit -m "feat(desktop): implement SidecarPool with external reuse, Busy-Aware LRU, and zero-orphan shutdown"
```

---

### Task 7: `ipc.rs` — REST (`workbench_fetch`), SSE (`workbench_open_sse`), Path Sanitization, 401 Refresh & `desktop_*` Commands

**Files:**
- Create: `apps/desktop/src-tauri/src/ipc.rs`
- Create: `apps/desktop/src-tauri/tests/ipc_integration.rs`
- Modify: `apps/desktop/src-tauri/src/lib.rs` (add `pub mod ipc;`)

**Step 1: Write failing unit & integration tests**

Create unit tests in `ipc.rs` + integration tests in `apps/desktop/src-tauri/tests/ipc_integration.rs` (using a local `tokio::net::TcpListener` mock HTTP+SSE server):
1. `validate_relative_api_path`:
   - Accepts `/capabilities`, `/sessions?limit=50`, `/sessions/s1/files/search?q=..&path=a..b.ts`, `/mcp/servers/gh/grants/a%2Fb`;
   - Rejects `capabilities` (missing leading `/`), `/../secret`, `/%2e%2e/secret`, `/sessions/s1#frag`, `/sessions\r\nX-Injected: 1`, `/http://evil.com`.
2. `workbench_fetch` integration:
   - Injects `Authorization: Bearer <token>`, strips caller-supplied `Authorization`/`Host`/`Origin`/`Cookie`;
   - Sends `Origin: tauri://localhost` when in `allowed_origins`, omits `Origin` when not in `allowed_origins`;
   - Rejects responses larger than 16 MiB (`MAX_FETCH_RESPONSE_BYTES`);
   - Cancels in-flight slow request via `workbench_abort_fetch(request_id)`.
3. Unified 401 refresh integration (REST + SSE):
   - Mock external server #1 returns `401 workbench.unauthenticated`, meanwhile mock external server #2 starts on a NEW loopback port with a NEW 64-hex token and updates `workbench.json`;
   - Single `workbench_fetch` call transparently refreshes `listen_addr` + `pid` + `token` and succeeds 200 on server #2;
   - Same transparent single-retry works on `workbench_open_sse` handshake!
4. `workbench_open_sse` & `workbench_close_sse` integration:
   - Forwards `Last-Event-ID`, emits `Open` -> `Event` (including `WatchCursorOutOfRange` and multi-byte UTF-8) -> `Closed` via a testable `SseMessageSink` trait (implemented by `tauri::ipc::Channel<SseChannelMessage>` in production and `mpsc::UnboundedSender` in tests!);
   - Calling `workbench_close_sse` immediately cancels backend stream and decrements `active_sse_streams` back to 0.
5. `desktop_*` DTO audit:
   - Serialize `DesktopBootstrapPayload`, `WorkspaceReadyPayload`, `WorkspaceListPayload`, `SidecarStatusEvent` and assert ZERO occurrences of any `bootstrap_token` in JSON output.

**Step 2: Run tests to verify failure**

Run: `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --features test-mock-sidecar --test ipc_integration`
Expected: FAIL before `ipc.rs` is implemented.

**Step 3: Implement `ipc.rs`**

Implement:
- `AppRuntime` holding `Arc<SidecarPool>`, `Arc<SseRegistry>`, `Arc<FetchAbortRegistry>`, `Arc<tokio::sync::Mutex<DesktopStateStore>>`, `active_instance_id: Arc<RwLock<Option<String>>>`, and `is_quitting: Arc<AtomicBool>`.
- `pub trait SseMessageSink: Send + Sync + 'static { fn send(&self, msg: SseChannelMessage) -> Result<(), DesktopError>; }` (impl for `tauri::ipc::Channel<SseChannelMessage>`).
- Pure async core functions (`execute_workbench_fetch`, `execute_workbench_abort_fetch`, `execute_workbench_open_sse`, `execute_workbench_close_sse`, `execute_desktop_bootstrap`, `execute_desktop_open_workspace`, `execute_desktop_switch_workspace`, `execute_desktop_list_workspaces`, `execute_desktop_remove_recent_workspace`, `execute_desktop_restart_workspace`) plus thin `#[tauri::command]` wrappers matching the exact signatures in §0.1 and §0.2!

**Step 4: Run tests to verify pass**

Run: `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --features test-mock-sidecar --test ipc_integration && cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --lib ipc::tests`
Expected: PASS.

**Step 5: Commit**

```bash
git add apps/desktop/src-tauri/src/ipc.rs apps/desktop/src-tauri/src/lib.rs apps/desktop/src-tauri/tests/ipc_integration.rs
git commit -m "feat(desktop): implement zero-token REST/SSE IPC commands and desktop workspace commands"
```

---

### Task 8: `tray.rs`, `lib.rs` App Assembly & Full M2 Verification

**Files:**
- Create: `apps/desktop/src-tauri/src/tray.rs`
- Modify: `apps/desktop/src-tauri/src/lib.rs`
- Modify: `apps/desktop/src-tauri/src/main.rs`
- Modify: `package.json` (add `"desktop:test:rust"`)

**Step 1: Implement `tray.rs` and full Tauri v2 builder wiring in `lib.rs`**

In `apps/desktop/src-tauri/src/tray.rs`:
- Build system tray menu with:
  - `show` ("打开 Zen Workbench")
  - `open_folder` ("打开文件夹...") — focuses main window and emits `desktop://request-open-folder`
  - `recent` submenu (dynamic recent workspaces)
  - disabled status item (`托管引擎：X/2 · 外部接入：Y`)
  - separator
  - `quit` ("彻底退出 Zen Workbench") -> invokes `trigger_graceful_quit(app)`
- `restore_main_window(app)`: `unminimize()` + `show()` + `set_focus()`.
- `trigger_graceful_quit(app)`:
  1. `if runtime.is_quitting.swap(true, Ordering::SeqCst) { return; }` (idempotent guard);
  2. Spawn async shutdown task: `runtime.sse_registry.cancel_all()`, `runtime.fetch_registry.cancel_all()`, `runtime.pool.shutdown_all().await`, flush `desktop-state.json`;
  3. Only AFTER `shutdown_all().await` completes, call `app.exit(0)`.

In `apps/desktop/src-tauri/src/lib.rs`:
- Wire plugins:
  - `tauri_plugin_single_instance::init(|app, _args, _cwd| restore_main_window(app))`
  - `tauri_plugin_dialog::init()`
- Register all 10 commands in `tauri::generate_handler![...]`:
  - `ipc::workbench_fetch`, `ipc::workbench_abort_fetch`, `ipc::workbench_open_sse`, `ipc::workbench_close_sse`
  - `ipc::desktop_bootstrap`, `ipc::desktop_open_workspace`, `ipc::desktop_switch_workspace`, `ipc::desktop_list_workspaces`, `ipc::desktop_remove_recent_workspace`, `ipc::desktop_restart_workspace`
- Attach `on_window_event`:
  - `WindowEvent::CloseRequested { api, .. }`: if `!runtime.is_quitting.load(Ordering::SeqCst)` and `close_to_tray` -> `api.prevent_close()` + `window.hide()`;
  - `WindowEvent::Destroyed`: cancel residual SSE streams (`runtime.sse_registry.cancel_all()`).
- Use `app.build(...)?.run(|app_handle, event| ...)`:
  - `RunEvent::ExitRequested { api, .. }`: if `!runtime.is_quitting.load(Ordering::SeqCst)` -> `api.prevent_exit(); trigger_graceful_quit(app_handle.clone());`
  - `#[cfg(target_os = "macos")] RunEvent::Reopen { has_visible_windows: false, .. }` -> `restore_main_window(app_handle)`.
- Also register a background 30s idle-eviction reaper task on Tokio runtime that checks `pending_eviction` slots in `SidecarPool` and evicts them once idle, emitting `desktop://sidecar-status` and updating tray status text.

Update root `package.json` to add:
```json
"desktop:test:rust": "cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --features test-mock-sidecar"
```

**Step 2: Run full M2 Rust + Monorepo verification**

Run:
```bash
cargo check --manifest-path apps/desktop/src-tauri/Cargo.toml
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --features test-mock-sidecar
pnpm check:contract && pnpm typecheck && pnpm test && pnpm test:scripts
```
Expected:
- `cargo check` (default features, WITHOUT `test-mock-sidecar`) exits 0 with zero warnings on unused public contracts;
- `cargo test --features test-mock-sidecar` passes 100% of unit tests (`error`, `state`, `profile`, `discovery`, `sse`, `ipc`) and real-process integration tests (`sidecar_integration`, `ipc_integration`);
- `pnpm check:contract && pnpm typecheck && pnpm test && pnpm test:scripts` all pass.

**Step 3: Audit zero-modification red lines**

Run:
```bash
git diff --stat d3b561c..HEAD -- packages/ui apps/web
```
Expected: empty output (0 lines changed in `packages/ui` and `apps/web`).

**Step 4: Commit**

```bash
git add apps/desktop/src-tauri/src/tray.rs apps/desktop/src-tauri/src/lib.rs apps/desktop/src-tauri/src/main.rs package.json
git commit -m "feat(desktop): wire Tauri v2 tray, single-instance, macOS reopen, and graceful quit"
```
