# Zen Workbench Desktop M4 (Dual-Platform Packaging, CI Matrix & 11-Item Smoke Acceptance) Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Complete M4 of the Zen Workbench Tauri v2 desktop rollout — wire `@tauri-apps/cli` v2, production icons, Windows (NSIS `.exe` + WiX `.msi`) and macOS (`.dmg` + `.app`) packaging metadata, automated post-build bundle integrity verification, real `zen-personal v0.34.0` end-to-end smoke tests, cross-platform GitHub Actions packaging workflow, and the 11-item clean-machine smoke acceptance runbook — while preserving **0 lines modified in `packages/ui`, `apps/web`, and `zen-agent`**.

**Architecture:** Packaging builds strictly on M1 (`scripts/stage-sidecar.mjs`), M2 (`apps/desktop/src-tauri` commit `9c17522`), and M3 (`apps/desktop/src` commit `f5b7465`). Under Option A (zero changes to `zen-agent v0.34.0`), installers bundle only the Tauri shell and the SHA-256-verified `zen-personal-<triple>` `externalBin` — zero embedding model weights and zero unused ORT dylibs. A standalone `scripts/verify-desktop-bundle.mjs` script enforces bundle hygiene and generates `SHA256SUMS.txt` after every build, and a real-binary smoke suite (`tests/real_sidecar_smoke.rs`) verifies live `zen-personal v0.34.0` integration before installer sign-off.

**Tech Stack:** Tauri CLI v2 (`@tauri-apps/cli`), NSIS + WiX (Windows), DMG + App Bundle + `codesign` (macOS), Node.js 22 built-ins (`node:fs`, `node:crypto`, `node:test`), Rust 1.91+ (`cargo test`), GitHub Actions (`windows-latest`, `macos-14`, `macos-15-intel`).

**Authoritative Inputs:**
- Design Spec (v1.1): [2026-12-30-zen-workbench-desktop-tauri-design.md](../specs/2026-12-30-zen-workbench-desktop-tauri-design.md) (§3.2, §3.3, §8.3, §9)
- Completed M1–M3 Baseline: commit `f5b7465` (`packages/ui` & `apps/web` untouched)

---

### Task 1: Add `@tauri-apps/cli` v2, Packaging Scripts & Platform Bundle Metadata (`tauri.conf.json`)

**Files:**
- Modify: `apps/desktop/package.json`
- Modify: `package.json`
- Modify: `apps/desktop/src-tauri/tauri.conf.json`
- Create: `apps/desktop/src-tauri/entitlements.plist`

**Step 1: Add `@tauri-apps/cli` and explicit platform build scripts**

Update `apps/desktop/package.json`:
- Add `"@tauri-apps/cli": "^2.5.0"` to `devDependencies`.
- Add scripts:
  ```json
  "tauri": "tauri",
  "tauri:dev": "tauri dev",
  "tauri:build:win": "tauri build --bundles nsis,msi",
  "tauri:build:mac": "tauri build --bundles dmg,app"
  ```

Update root `package.json` scripts:
```json
    "desktop:tauri": "pnpm --filter @zen-agent/workbench-desktop tauri",
    "desktop:tauri:dev": "pnpm --filter @zen-agent/workbench-desktop tauri:dev",
    "desktop:build:win": "pnpm --filter @zen-agent/workbench-desktop tauri:build:win",
    "desktop:build:mac": "pnpm --filter @zen-agent/workbench-desktop tauri:build:mac",
    "verify:desktop-bundle": "node scripts/verify-desktop-bundle.mjs",
```

**Step 2: Harden `apps/desktop/src-tauri/tauri.conf.json` and add macOS `entitlements.plist`**

Update `bundle` section in `apps/desktop/src-tauri/tauri.conf.json`:

```json
  "bundle": {
    "active": true,
    "targets": "all",
    "publisher": "Zen Agent",
    "category": "DeveloperTool",
    "shortDescription": "Local personal workbench for Zen Agent",
    "longDescription": "Standalone Tauri v2 desktop workbench for local zen-personal workspaces with zero-token IPC and multi-workspace management.",
    "externalBin": ["binaries/zen-personal"],
    "icon": [
      "icons/32x32.png",
      "icons/128x128.png",
      "icons/128x128@2x.png",
      "icons/icon.icns",
      "icons/icon.ico"
    ],
    "windows": {
      "webviewInstallMode": {
        "type": "downloadBootstrapper"
      },
      "nsis": {
        "installMode": "currentUser",
        "languages": ["SimpChinese", "English"],
        "displayLanguageSelector": false
      },
      "wix": {
        "language": ["en-US"]
      }
    },
    "macOS": {
      "minimumSystemVersion": "12.0",
      "hardenedRuntime": true,
      "entitlements": "entitlements.plist"
    }
  }
```

Create minimal `apps/desktop/src-tauri/entitlements.plist` (Option A — NO `disable-library-validation`, NO `allow-unsigned-executable-memory`, strictly minimal Hardened Runtime entitlements):

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>com.apple.security.network.client</key>
  <true/>
</dict>
</plist>
```

**Step 3: Install `@tauri-apps/cli` and validate Tauri config schema**

Run (outside sandbox on Windows for `pnpm install`):
```bash
pnpm install
pnpm desktop:tauri info
```
Expected: `@tauri-apps/cli` v2 prints environment info cleanly and parses `tauri.conf.json` with zero schema errors.

**Step 4: Commit**

```bash
git add apps/desktop/package.json package.json pnpm-lock.yaml apps/desktop/src-tauri/tauri.conf.json apps/desktop/src-tauri/entitlements.plist
git commit -m "chore(desktop): wire @tauri-apps/cli v2, platform bundle config, and macOS entitlements"
```

---

### Task 2: Generate Production-Grade Branded Desktop & Tray Icon Set

**Files:**
- Create: `apps/desktop/src-tauri/icons/app-icon.svg` (canonical vector source)
- Replace/Create: `apps/desktop/src-tauri/icons/32x32.png`, `128x128.png`, `128x128@2x.png`, `icon.png`, `icon.ico`, `icon.icns`

**Step 1: Author crisp vector master icon & render 1024x1024 PNG**

Create a clean, geometric Zen Workbench icon (`app-icon.svg`, slate-900 rounded tile with minimalist zen glyph / workbench mark, legible at 16px tray size and 256px taskbar/Dock size) and rasterize to a 1024×1024 master PNG.

**Step 2: Generate full Tauri icon set via `tauri icon`**

Run:
```bash
pnpm desktop:tauri icon apps/desktop/src-tauri/icons/icon.png --output apps/desktop/src-tauri/icons
```
Expected: generates multi-resolution `icon.ico` (16/24/32/48/64/128/256px), `icon.icns`, `32x32.png`, `128x128.png`, `128x128@2x.png`.

**Step 3: Verify `cargo check` passes with updated icons**

Run:
```bash
cargo check --manifest-path apps/desktop/src-tauri/Cargo.toml
```
Expected: PASS (exit 0, zero warnings).

**Step 4: Commit**

```bash
git add apps/desktop/src-tauri/icons
git commit -m "chore(desktop): add production multi-resolution desktop and tray icon assets"
```

---

### Task 3: `scripts/verify-desktop-bundle.mjs` — Post-Build Bundle Hygiene, No-Weights & Checksum Verifier

**Files:**
- Create: `scripts/verify-desktop-bundle.mjs`
- Create: `scripts/verify-desktop-bundle.test.mjs`

**Step 1: Write the failing unit tests**

Create `scripts/verify-desktop-bundle.test.mjs` (using `node:test` + `node:assert/strict`) covering:
1. **Frontend dist CSS check (`verifyFrontendDist`)**:
   - Passes when `index.html` and `assets/*.css` exist and built CSS contains representative `packages/ui` Tailwind utility selectors (verifying `@source "../../../packages/ui/src"` took effect);
   - Fails closed if `index.html` missing or `assets/*.css` is missing/empty.
2. **Forbidden payload audit (`auditBundleTree`)**:
   - Recursively scans unpacked bundle directory (e.g., `.app` bundle or staging dir) and **fails closed** if any forbidden artifact is present:
     - Model weights: `*.onnx`, `*.safetensors`, `tokenizer.json`, `model.bin`
     - Unreferenced ORT dynamic libraries (Option A red line): `onnxruntime.dll`, `onnxruntime_providers_shared.dll`, `libonnxruntime*.dylib`, `libonnxruntime*.so*`
     - Any accidental `workbench.json` or `.env` file
3. **Windows installer check (`verifyPlatformBundles` for `win32`)**:
   - Verifies both NSIS (`bundle/nsis/*-setup.exe` or `*.exe`) AND WiX MSI (`bundle/msi/*.msi`) exist and are non-empty;
   - Writes deterministic `SHA256SUMS.txt` containing 64-hex SHA-256 digests for each installer.
4. **macOS bundle check (`verifyPlatformBundles` for `darwin`)**:
   - Verifies both `bundle/dmg/*.dmg` and `bundle/macos/*.app` exist;
   - Verifies `.app/Contents/MacOS/zen-personal` exists and is non-empty (and executable on Unix);
   - Runs `auditBundleTree` on `.app`;
   - Optionally runs `codesign --verify --deep --strict` when `--require-signed` is passed.

**Step 2: Run test to verify failure**

Run: `node --test scripts/verify-desktop-bundle.test.mjs`
Expected: FAIL because `scripts/verify-desktop-bundle.mjs` does not exist yet.

**Step 3: Implement `scripts/verify-desktop-bundle.mjs`**

Implement exported functions (`verifyFrontendDist`, `auditBundleTree`, `verifyPlatformBundles`, `writeSha256Sums`) plus CLI entrypoint supporting:
- `--platform win32|darwin` (defaults to `process.platform`)
- `--dist-dir <path>` (defaults to `apps/desktop/dist`)
- `--bundle-dir <path>` (defaults to `apps/desktop/src-tauri/target/release/bundle`)
- `--checksums-out <path>` (optional path to write `SHA256SUMS.txt`)
- `--require-signed` (boolean, enforces `codesign --verify --deep --strict` on macOS)

**Step 4: Run tests to verify pass**

Run: `pnpm test:scripts`
Expected: PASS (both `scripts/stage-sidecar.test.mjs` and `scripts/verify-desktop-bundle.test.mjs` green).

**Step 5: Commit**

```bash
git add scripts/verify-desktop-bundle.mjs scripts/verify-desktop-bundle.test.mjs
git commit -m "feat(scripts): add post-build desktop bundle verifier and SHA256SUMS generator"
```

---

### Task 4: Real `zen-personal v0.34.0` End-to-End Rust Smoke Test Suite

**Files:**
- Create: `apps/desktop/src-tauri/tests/real_sidecar_smoke.rs`
- Modify: `package.json` (add `"desktop:smoke:real-sidecar"`)

**Step 1: Write `apps/desktop/src-tauri/tests/real_sidecar_smoke.rs`**

All tests early-return cleanly if `ZEN_DESKTOP_TEST_PERSONAL_BIN` env var is unset (so default `cargo test` without a real `zen-personal` binary stays green!), and when `ZEN_DESKTOP_TEST_PERSONAL_BIN` IS set, execute 5 real end-to-end assertions against the actual `zen-personal v0.34.0` binary:
1. `real_dual_managed_workspaces_boot_and_serve_rest_and_sse`:
   - Boots two real fresh workspaces (WS1 & WS2) concurrently via `AppRuntime` -> verifies both initialize `.zen-agent/service.json`, patch `allowed_origins: ["tauri://localhost"]`, bind distinct dynamic gRPC & workbench ports (zero `50051` collision!), pass `execute_workbench_fetch("/capabilities")` & `POST /sessions` & `execute_workbench_open_sse("/sessions/{id}/events")` receiving `SseChannelMessage::Open`, then `workbench_close_sse` cleanly releases stream count to 0.
2. `real_lru_cap_2_evicts_third_workspace_cleanly`:
   - Opens WS1 -> WS2 -> WS3 against real `zen-personal` -> verifies WS1 exits cleanly, `managed_count == 2`, and switching back to WS1 cold-starts cleanly.
3. `real_external_personal_process_reused_without_origin_403_and_survives_quit`:
   - Spawns an external `zen-personal` configured with `static_dir` and empty `allowed_origins` -> `execute_desktop_open_workspace` attaches as `AttachedExternal` without mutating `service.json` -> `execute_workbench_fetch("/capabilities")` returns 200 (zero 403!) -> `rt.shutdown()` terminates 0 external processes and leaves external `zen-personal` alive.
4. `real_team_enforced_profile_fails_closed_without_mutation`:
   - Writes `{"auth":{"mode":"team_enforced"}}` -> `execute_desktop_open_workspace` fails with `desktop.team_enforced`, leaves `service.json` byte-for-byte intact, spawns zero sidecar.
5. `real_shutdown_leaves_zero_orphan_processes`:
   - Verifies all managed `zen-personal` PIDs are dead and PID-matched `workbench.json` files removed after `rt.shutdown()`.

**Step 2: Verify compilation and run against local staged `zen-personal` (if present)**

Run:
```bash
cargo check --manifest-path apps/desktop/src-tauri/Cargo.toml --tests --features test-mock-sidecar
pnpm desktop:test:rust
```
And with a real `zen-personal v0.34.0` binary staged locally:
```bash
ZEN_DESKTOP_TEST_PERSONAL_BIN=apps/desktop/src-tauri/binaries/zen-personal-x86_64-pc-windows-msvc.exe cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --test real_sidecar_smoke -- --nocapture
```
Expected: 5/5 real-binary smoke tests PASS (or clean skip when env var is unset).

**Step 3: Commit**

```bash
git add apps/desktop/src-tauri/tests/real_sidecar_smoke.rs package.json
git commit -m "test(desktop): add real zen-personal v0.34.0 end-to-end Rust smoke suite"
```

---

### Task 5: Cross-Platform GitHub Actions Packaging Workflow & `README.md` Desktop Guide

**Files:**
- Create: `.github/workflows/desktop-release.yml`
- Modify: `README.md`

**Step 1: Create `.github/workflows/desktop-release.yml`**

Triggers: `workflow_dispatch` (with `zen_agent_version` default `v0.34.0`, `zen_agent_repo` input) + tag push `desktop-v*`.

Jobs:
1. **`verify-workspace`** (`ubuntu-latest`):
   - `pnpm install --frozen-lockfile`
   - `pnpm check:contract && pnpm typecheck && pnpm test && pnpm test:scripts`
2. **`package-desktop`** (`needs: verify-workspace`, matrix):
   - `{ os: windows-latest, target: x86_64-pc-windows-msvc, bundles: "nsis,msi", platform: win32 }`
   - `{ os: macos-14, target: aarch64-apple-darwin, bundles: "dmg,app", platform: darwin }`
   - `{ os: macos-15-intel, target: x86_64-apple-darwin, bundles: "dmg,app", platform: darwin }`
   - Steps:
     1. Checkout + setup Node 22 + pnpm 10 + Rust stable (`rust-version` 1.91+) + target triple.
     2. Stage sidecar with SHA-256 verification:
        `pnpm stage:sidecar --source release --repo <repo> --version <ver> --target ${{ matrix.target }}`
     3. Run full Rust unit + mock integration tests:
        `pnpm desktop:test:rust`
     4. Run real-sidecar smoke suite against the staged binary:
        `ZEN_DESKTOP_TEST_PERSONAL_BIN=apps/desktop/src-tauri/binaries/zen-personal-${{ matrix.target }}... cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --test real_sidecar_smoke`
     5. Build native installers:
        `pnpm --filter @zen-agent/workbench-desktop tauri build --target ${{ matrix.target }} --bundles ${{ matrix.bundles }}`
        (forwards optional `APPLE_SIGNING_IDENTITY`, `APPLE_ID`, `APPLE_PASSWORD`, `APPLE_TEAM_ID`, `APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD` secrets when configured).
     6. Verify built bundle hygiene & generate `SHA256SUMS.txt`:
        `node scripts/verify-desktop-bundle.mjs --platform ${{ matrix.platform }} --bundle-dir apps/desktop/src-tauri/target/${{ matrix.target }}/release/bundle --checksums-out dist-checksums/${{ matrix.target }}-SHA256SUMS.txt`
     7. Upload installers + checksums via `actions/upload-artifact@v4`.

**Step 2: Update `README.md`**

Update workspace topology (45 paths / 47 operations, add `apps/desktop`, `scripts/stage-sidecar.mjs`, `scripts/verify-desktop-bundle.mjs`) and document local desktop dev, sidecar staging, and Windows/macOS packaging commands.

**Step 3: Validate YAML syntax & commit**

```bash
git add .github/workflows/desktop-release.yml README.md
git commit -m "ci(desktop): add Windows and macOS Tauri v2 packaging workflow and README docs"
```

---

### Task 6: 11-Item Clean-Machine Smoke Acceptance Runbook, Local Windows Packaging Smoke & Final Audit

**Files:**
- Create: `docs/checklists/2026-12-30-desktop-m4-smoke-checklist.md`

**Step 1: Author the 11-item clean-machine acceptance runbook**

Create `docs/checklists/2026-12-30-desktop-m4-smoke-checklist.md` encoding the exact commands, observable assertions, and Windows x64 / macOS Apple Silicon (+ optional Intel) sign-off columns for all 11 items in Design Spec §8.3:
1. Staging SHA-256 verification + dual-platform installer build (`.exe` NSIS, `.msi` WiX, `.dmg`, `.app`) + `verify-desktop-bundle.mjs` zero-weights check + macOS `codesign --verify --deep --strict`
2. Fresh install double-click zero-friction boot (`~/ZenWorkspace` auto-created, zero `ConnectUnlockView` flash, live streaming chat)
3. DevTools audit: zero `bootstrap_token` in `localStorage`/`sessionStorage`/DOM/Zustand/IPC + zero CSP violations
4. Single-instance wakeup (second launch focuses existing window) + macOS Dock `Reopen`
5. Multi-workspace parallel run (A/B/C): zero `50051` collision, zero `MCP`/`Memory`/`Ops` panel leakage, managed `zen-personal` count `<= 2`
6. External `zen-personal` (`static_dir`-only) reuse (zero 403 Origin error) & stays alive after desktop quit
7. Close-to-tray + 30s async shell task survival & intact artifact after tray restore
8. Tray「彻底退出 Zen Workbench」zero orphan managed `zen-personal` processes (`Get-Process` / `pgrep`)
9. Windows Task Manager force-kill Job Object cleanup & stale `workbench.json` cold-start recovery
10. Fail-Closed (`auth.mode = "team_enforced"`, `feishu != null`, corrupt JSON): untouched `service.json`, zero sidecar spawned
11. System HTTP proxy (`127.0.0.1:7890`) enabled: loopback REST & SSE unaffected (`.no_proxy()`)

**Step 2: Run real local Windows build & bundle verification**

Run on the Windows host (with local `zen-personal` staged from `../zen-agent`):
```bash
pnpm stage:sidecar --source local --zen-agent-dir ../zen-agent
pnpm stage:sidecar --verify
pnpm desktop:build:win
pnpm verify:desktop-bundle --platform win32 --checksums-out apps/desktop/src-tauri/target/release/bundle/SHA256SUMS.txt
```
Expected:
- NSIS `.exe` and WiX `.msi` installers produced cleanly under `apps/desktop/src-tauri/target/release/bundle/{nsis,msi}/`;
- `verify-desktop-bundle.mjs` passes with zero model weights / zero stray ORT dylibs and emits `SHA256SUMS.txt`;
- Execute Windows smoke items 1–11 against the installed `.exe`/`.msi` and record pass/fail evidence in `docs/checklists/2026-12-30-desktop-m4-smoke-checklist.md` (and trigger GitHub Actions `desktop-release.yml` or macOS host for macOS `.dmg`/`.app` sign-off).

**Step 3: Final M1–M4 full monorepo & red-line audit**

Run:
```bash
pnpm check:contract && pnpm typecheck && pnpm test && pnpm test:scripts && pnpm desktop:test:rust
git diff --stat 3b3b6b4..HEAD -- packages/ui apps/web
```
Expected:
- Every check passes 100%;
- `packages/ui` and `apps/web` diff across the ENTIRE M1–M4 rollout = **0 lines**.

**Step 4: Commit**

```bash
git add docs/checklists/2026-12-30-desktop-m4-smoke-checklist.md
git commit -m "docs(checklists): add M4 Windows and macOS 11-item smoke acceptance runbook"
```
