# zen-workbench

Standalone personal workbench & reusable multi-agent UI foundation for `zen-agent` (`zen.workbench/v1`, 55 paths / 63 operations).

## Workspace Topology

- `contracts/workbench-v1.openapi.json` — Synced & SHA-256 verified against `zen-agent/docs/contracts/workbench-v1.openapi.json`
- `packages/sdk` (`@zen-agent/workbench-sdk`) — Typed 47-operation client, Tauri-ready `WorkbenchTransport`, `BrowserFetchTransport`, `TauriIpcTransport`, SSE parser & deterministic reducer, `AgentInstanceRegistry`
- `packages/ui` (`@zen-agent/workbench-ui`) — `<ZenWorkbenchApp />`, `<ZenCopilotPanel />`, `WorkbenchHostPlugin` slots, XSS-safe Markdown, and full workbench feature panels
- `apps/web` (`@zen-agent/workbench-web`) — Standalone Vite 6 SPA (`/` and top-level `/embed` route) building pure static `dist/` for `zen-personal` `[local_workbench].static_dir`
- `apps/desktop` (`@zen-agent/workbench-desktop`) — React and Tauri v2 shell for Windows and macOS, with managed workspaces, tray controls, and local IPC
- `scripts/stage-sidecar.mjs` — Stage a local or released engine and verify its SHA-256 manifest
- `scripts/verify-desktop-bundle.mjs` — Audit packaged files and emit installer checksums

## Local packages

Run `pnpm install --frozen-lockfile` and `pnpm build` from the workspace root. The SDK and UI export compiled ESM and declarations from `dist`. Build them before running the standalone app, tests or type checks. Rebuild the changed package during development.

```sh
mkdir -p dist
(cd packages/sdk && pnpm pack --pack-destination ../../dist)
(cd packages/ui && pnpm pack --pack-destination ../../dist)
```

Install both archives together in the host with React and React DOM 19. Import `@zen-agent/workbench-ui/styles.css` once. The stylesheet applies to the panel root and its children, including the runs dialog.

Use one `<ZenCopilotPanel embedded />` per page. Supply a stable `client` with a host-managed transport and a container with a defined height. Use `externalScope` or a React key to change contexts. Pass `resume` at mount, save new IDs with `onSessionChange`, advance the cursor with `onRuntimeEvent` and replace it on `onCursorReset`. An unbound panel creates a session on first submit. `prepareTurn` captures the request before any asynchronous work. `canSubmit={false}` disables sending and approvals. Enforce authorization in the service as well.

The standalone `/` and `/embed` routes keep their usual unlock flow. `/embed?embedded=1` opts into the compact host-managed layout for local integration checks.

## Desktop development

Use Node 22, the pnpm 10 version pinned in `package.json`, Rust stable 1.91 or newer and the [Tauri v2 platform prerequisites](https://v2.tauri.app/start/prerequisites/). Run commands from the repository root. The shell starts a local personal workspace and passes requests over Tauri IPC. The browser UI never needs the engine's bootstrap token.

```sh
corepack enable pnpm
pnpm install --frozen-lockfile
pnpm build
pnpm desktop:tauri info
```

Stage the native `zen-personal` for the build host. [The engine pin](apps/desktop/zen-agent.rev) identifies the exact `ddxsoft/zen-agent` commit. It locks the five public Taiyi crates to [v0.4.8](https://github.com/ddxsoft/taiyi-llm/tree/e2dc2fe9a1cc940daf63c18f47c189347b5a6ab0). Use a clean checkout of that commit next to this repository.

```sh
engine="$(tr -d '\r\n' < apps/desktop/zen-agent.rev)"
test "$(git -C ../zen-agent rev-parse HEAD)" = "$engine" || exit 1
test -z "$(git -C ../zen-agent status --porcelain)" || exit 1
cargo build --locked --release --manifest-path ../zen-agent/Cargo.toml -p zen-personal &&
  pnpm stage:sidecar --source local --zen-agent-dir ../zen-agent --version "$engine" &&
  pnpm stage:sidecar --verify --version "$engine"
```

Use `--bin <path>` in place of `--zen-agent-dir` for a separately built binary from the same commit. To stage a published release, use `pnpm stage:sidecar --source release --repo ddxsoft/zen-agent --version <release-tag>`. It must provide a raw `zen-personal-<triple>[.exe]` file and `SHA256SUMS.txt`. Keep the ignored binaries directory and its manifest local.

| Command | Purpose |
| --- | --- |
| `pnpm desktop:tauri:dev` | Launch the native shell and Vite server on loopback port 5173. |
| `pnpm desktop:dev` / `pnpm desktop:build:ui` | Serve or build the desktop frontend alone. Native IPC requires Tauri. |
| `pnpm desktop:test:rust` | Run native unit and mock integration tests. |
| `pnpm desktop:smoke:real-sidecar` | Run five live tests. Set `ZEN_DESKTOP_TEST_PERSONAL_BIN` to the staged executable first. Without it, these tests report a skip and return early. |

## Packaging and acceptance

The build hook verifies the staged binary again. Build on the target OS with a native Rust toolchain. Bundle only the shell and the personal engine. Keep embedding weights, standalone ONNX Runtime libraries, credentials and runtime discovery files out of the package.

**Windows x64** uses NSIS for a current-user install and WiX for MSI.

```powershell
$env:ZEN_DESKTOP_TEST_PERSONAL_BIN = (Resolve-Path apps/desktop/src-tauri/binaries/zen-personal-x86_64-pc-windows-msvc.exe).Path
pnpm desktop:smoke:real-sidecar
pnpm desktop:build:win
pnpm verify:desktop-bundle --platform win32
```

The verifier checks the frontend, bundle tree and nonempty installers. For a payload audit, pass `--unpacked-dir <dir>` for each extracted installer and `--staged-sidecar <path>` to compare the installed engine hashes. See the [acceptance checklist](docs/checklists/2026-12-30-desktop-m4-smoke-checklist.md) for extraction commands and the 11 clean-machine checks.

**macOS** uses an application bundle and DMG. Use an Apple Silicon host for `aarch64-apple-darwin` or an Intel host for `x86_64-apple-darwin`.

Build the pinned personal engine on the target Mac. Docker workspace output approval requires Linux or Windows filesystem support and remains unavailable on macOS.

```sh
export ZEN_DESKTOP_TEST_PERSONAL_BIN="$PWD/apps/desktop/src-tauri/binaries/zen-personal-$(rustc -vV | sed -n 's/^host: //p')"
pnpm desktop:smoke:real-sidecar
APPLE_SIGNING_IDENTITY="${APPLE_SIGNING_IDENTITY:--}" pnpm desktop:build:mac
pnpm verify:desktop-bundle --platform darwin --require-signed
```

Local outputs and the default `SHA256SUMS.txt` are in `apps/desktop/src-tauri/target/release/bundle/`. For an explicit `--target`, use `--bundle-dir apps/desktop/src-tauri/target/<triple>/release/bundle`. Hashes use flat filenames, so put the installers next to their checksum file before running `shasum -a 256 -c`.

### GitHub Actions

[Desktop release](.github/workflows/desktop-release.yml) runs on manual dispatch or a `desktop-v*` tag. After the workspace checks, native jobs build for Windows x64 and both Mac architectures. Each job runs five live tests after verifying its engine. The Windows job extracts both installers, installs the MSI on its disposable runner, compares both executables with the extracted files and uninstalls the application. Each Mac job checks the signatures, executable bits and contents of the expanded `.app.zip` and read-only mounted DMG. It verifies the binary architectures and repeats the five live tests with the engine inside the DMG. Each successful job verifies the final SHA-256 checksums and uploads the packages with the checksum file.

Leave `zen_agent_version` blank for the default source build. CI verifies the checkout against [the pinned commit](apps/desktop/zen-agent.rev), fetches dependencies with `cargo fetch --locked` and builds `zen-personal` with `--frozen`. The original `zen-agent v0.34.0` tag predates the Mac fix and retains its original lockfile. An explicit version selects a published release and fails if files or checksums are missing or invalid. Other repositories require an explicit release tag.

For distribution, configure [Apple code signing and notarization](https://v2.tauri.app/distribute/sign/macos/) with `APPLE_SIGNING_IDENTITY`, `APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`, `APPLE_ID`, `APPLE_PASSWORD` and `APPLE_TEAM_ID`. CI supplies Apple credentials only for the official engine repository. Without a signing identity it uses an ad-hoc signature for testing. A successful local signature check alone does not establish Developer ID trust or notarization.
