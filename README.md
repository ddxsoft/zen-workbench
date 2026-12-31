# zen-workbench

Standalone personal workbench & reusable multi-agent UI foundation for `zen-agent` (`zen.workbench/v1`, 45 paths / 47 operations).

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

Stage the native `zen-personal` for the build host. With a checkout of the `v0.34.0` tag next to this repository, run the following commands. Building the pinned engine requires read access to all repositories in its Cargo lockfile.

```sh
cargo build --locked --release --manifest-path ../zen-agent/Cargo.toml -p zen-personal
pnpm stage:sidecar --source local --zen-agent-dir ../zen-agent --version v0.34.0
pnpm stage:sidecar --verify --version v0.34.0
```

Use `--bin <path>` in place of `--zen-agent-dir` for a separately built binary. A GitHub release with a raw `zen-personal-<triple>[.exe]` asset and `SHA256SUMS.txt` can also be staged with `pnpm stage:sidecar --source release --repo ddxsoft/zen-agent --version v0.34.0`. Keep the ignored binaries directory and its manifest local.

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

The pinned `zen-agent v0.34.0` source currently fails to build on [Apple Silicon](https://github.com/ddxsoft/zen-workbench/actions/runs/52868566626/job/163706007623) and [Intel](https://github.com/ddxsoft/zen-workbench/actions/runs/52868566626/job/163668269837). Its filesystem broker calls Linux-only APIs. These commands require a compatible, verified native `zen-personal` for the target. CI still tests the desktop shell when the pinned engine fails to compile and withholds the Mac packages.

```sh
export ZEN_DESKTOP_TEST_PERSONAL_BIN="$PWD/apps/desktop/src-tauri/binaries/zen-personal-$(rustc -vV | sed -n 's/^host: //p')"
pnpm desktop:smoke:real-sidecar
APPLE_SIGNING_IDENTITY="${APPLE_SIGNING_IDENTITY:--}" pnpm desktop:build:mac
pnpm verify:desktop-bundle --platform darwin --require-signed
```

Local outputs and the default `SHA256SUMS.txt` are in `apps/desktop/src-tauri/target/release/bundle/`. For an explicit `--target`, use `--bundle-dir apps/desktop/src-tauri/target/<triple>/release/bundle`. Hashes use flat filenames, so put the installers next to their checksum file before running `shasum -a 256 -c`.

### GitHub Actions

[Desktop release](.github/workflows/desktop-release.yml) runs on manual dispatch or a `desktop-v*` tag. It verifies the workspace, then starts native jobs for Windows x64 and both Mac architectures. Each target runs the five live tests only after staging and verifying its native engine. The Windows job extracts both packages, installs the MSI on its disposable runner, compares both installed executables with the extracted files and uninstalls the application. Each successful target uploads its installers and checksums. Mac artifacts include a `.app.zip` made by `ditto`.

The default engine is `ddxsoft/zen-agent` at `v0.34.0`. Only when this official release is absent, CI builds the tag's pinned commit `5379909296a4f7df161d19e712b08bb8b99dc1cf` with its lockfile. Its public dependency `ddxsoft/taiyi-llm` is pinned to `v0.4.6` and requires no repository secret. A published release with missing or invalid checksums fails verification.

For distribution, configure [Apple code signing and notarization](https://v2.tauri.app/distribute/sign/macos/) with `APPLE_SIGNING_IDENTITY`, `APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`, `APPLE_ID`, `APPLE_PASSWORD` and `APPLE_TEAM_ID`. CI supplies Apple credentials only for the official engine repository. Without a signing identity it uses an ad-hoc signature for testing. A successful local signature check alone does not establish Developer ID trust or notarization.
