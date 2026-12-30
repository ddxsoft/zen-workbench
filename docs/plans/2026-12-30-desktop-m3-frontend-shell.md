# Zen Workbench Desktop M3 (Desktop React Thin Shell & Zero-Change UI Integration) Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Build `apps/desktop` (`@zen-agent/workbench-desktop`) as a thin React 19 + Vite 6 + Tailwind v4 Tauri v2 frontend shell that integrates M1's `TauriIpcTransport` and M2's Rust `desktop_*` / `workbench_*` IPC commands while reusing `@zen-agent/workbench-ui`'s `<ZenWorkbenchApp />` with **strictly 0 lines modified in `packages/ui` and `apps/web`**.

**Architecture:** `DesktopApp` acts as an outer lifecycle coordinator (`bootstrapping | switching | ready | error`) around `<ZenWorkbenchApp />`. It performs `desktop_bootstrap` and pre-connects `useWorkbenchStore` **before** mounting `<ZenWorkbenchApp />` (eliminating any 1-frame `<ConnectUnlockView />` flash), intercepts runtime disconnects/401/sidecar crashes into `<DesktopErrorView />`, and isolates workspace switching via a monotonic `switchEpoch`, `oldTransport.markSuperseded()`, full Zustand reset, new `WorkbenchClient`, and `<ZenWorkbenchApp key={`${instanceId}:${epoch}`} />` remount (preventing cross-workspace leakage in `McpPanel`, `OpsAndMetricsPanel`, and `MemoryPanel`). Native workspace controls ("Open Folder…", engine status badge, restart, recent-list management) mount via `WorkbenchHostPlugin.headerActions`, and all Tauri APIs are injected through a testable `DesktopHostBridge` interface.

**Tech Stack:** React 19.1, Vite 6.3, Tailwind CSS v4 (`@source "../../../packages/ui/src"`), TypeScript 5.8 (`strict`, `verbatimModuleSyntax`, `noUncheckedIndexedAccess`), `@tauri-apps/api` v2, `@tauri-apps/plugin-dialog` v2, Vitest 3.1 + Testing Library + jsdom.

**Authoritative Inputs:**
- Design Spec (v1.1): [2026-12-30-zen-workbench-desktop-tauri-design.md](../specs/2026-12-30-zen-workbench-desktop-tauri-design.md) (§5.3, §5.4, §7, §8.2)
- Completed M1 Transport: [packages/sdk/src/transport/tauri.ts](../../packages/sdk/src/transport/tauri.ts)
- Completed M2 Rust IPC & Events (commit `9c17522`): [apps/desktop/src-tauri/src/ipc.rs](../../apps/desktop/src-tauri/src/ipc.rs), [tray.rs](../../apps/desktop/src-tauri/src/tray.rs), [sidecar.rs](../../apps/desktop/src-tauri/src/sidecar.rs), [error.rs](../../apps/desktop/src-tauri/src/error.rs)

---

## 0. Verified M2↔M3 Wire Contract (Locked Against Commit `9c17522`)

### Desktop Commands & Payloads

| Command | JS `invoke` Args | Return Type |
| --- | --- | --- |
| `desktop_bootstrap` | `{}` | `DesktopBootstrapPayload` |
| `desktop_open_workspace` | `{ path: string }` | `WorkspaceReadyPayload` |
| `desktop_switch_workspace` | `{ instanceId: string }` | `WorkspaceReadyPayload` |
| `desktop_restart_workspace` | `{ instanceId: string }` | `WorkspaceReadyPayload` |
| `desktop_list_workspaces` | `{}` | `WorkspaceListPayload` |
| `desktop_remove_recent_workspace` | `{ instanceId: string }` | `void` |

```ts
export type SidecarMode = 'managed' | 'attached_external' | 'stopped';

export interface SidecarSummaryDto {
  managed_count: number;
  external_count: number;
  max_managed: number;
}

export interface RecentWorkspaceDto {
  instance_id: string;
  label: string;
  path: string;
  last_opened_at: string;
  mode: SidecarMode;
}

export interface WorkspaceReadyPayload {
  instance_id: string;
  label: string;
  path: string;
  workspace_id: string;
  mode: SidecarMode;
  recent_workspaces: RecentWorkspaceDto[];
  sidecar_summary: SidecarSummaryDto;
}

export interface DesktopBootstrapPayload {
  active_workspace: WorkspaceReadyPayload;
  recent_workspaces: RecentWorkspaceDto[];
  sidecar_summary: SidecarSummaryDto;
}

export interface WorkspaceListPayload {
  active_instance_id: string | null;
  recent_workspaces: RecentWorkspaceDto[];
  sidecar_summary: SidecarSummaryDto;
}

export interface DesktopErrorPayload {
  code: string;
  message: string;
  retryable: boolean;
  details?: string | null;
}

export interface SidecarStatusEvent {
  instance_id: string;
  mode: SidecarMode;
  status: 'ready' | 'draining' | 'crashed' | 'stopped';
  message?: string | null;
  sidecar_summary: SidecarSummaryDto;
}
```

### Desktop Events (Emitted by `apps/desktop/src-tauri/src/tray.rs`)

- `desktop://sidecar-status` → `SidecarStatusEvent`
- `desktop://request-open-folder` → `void`
- `desktop://request-switch-workspace` → `{ instance_id: string }`

---

### Task 1: Scaffold `apps/desktop` Workspace Package (Vite 6, React 19, Tailwind v4, Vitest)

**Files:**
- Create: `apps/desktop/package.json`
- Create: `apps/desktop/tsconfig.json`
- Create: `apps/desktop/vite.config.ts`
- Create: `apps/desktop/vitest.config.ts`
- Create: `apps/desktop/index.html`
- Create: `apps/desktop/src/styles.css`
- Create: `apps/desktop/src/vite-env.d.ts`
- Modify: `package.json` (root scripts: add `desktop:dev`, `desktop:build:ui`)

**Step 1: Create `apps/desktop/package.json` and configs**

Create `apps/desktop/package.json` (note `pnpm-workspace.yaml` already includes `apps/*`):

```json
{
  "name": "@zen-agent/workbench-desktop",
  "version": "0.34.0",
  "private": true,
  "type": "module",
  "scripts": {
    "dev": "vite",
    "build": "vite build",
    "preview": "vite preview",
    "typecheck": "tsc -p tsconfig.json --noEmit",
    "test": "vitest run"
  },
  "dependencies": {
    "@tauri-apps/api": "^2.5.0",
    "@tauri-apps/plugin-dialog": "^2.2.1",
    "@zen-agent/workbench-sdk": "workspace:*",
    "@zen-agent/workbench-ui": "workspace:*",
    "lucide-react": "^0.511.0",
    "react": "^19.1.0",
    "react-dom": "^19.1.0"
  },
  "devDependencies": {
    "@tailwindcss/vite": "^4.1.7",
    "@testing-library/jest-dom": "^6.6.3",
    "@testing-library/react": "^16.3.0",
    "@types/react": "^19.1.5",
    "@types/react-dom": "^19.1.5",
    "@vitejs/plugin-react": "^4.5.0",
    "jsdom": "^26.1.0",
    "tailwindcss": "^4.1.7",
    "typescript": "^5.8.3",
    "vite": "^6.3.5",
    "vitest": "^3.1.3"
  }
}
```

Create `apps/desktop/tsconfig.json`:

```json
{
  "extends": "../../tsconfig.base.json",
  "include": ["src", "tests"]
}
```

Create `apps/desktop/vite.config.ts` (aligned with `apps/desktop/src-tauri/tauri.conf.json` `devUrl: http://127.0.0.1:5173` and `frontendDist: ../dist`):

```ts
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  clearScreen: false,
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
  },
  build: {
    outDir: 'dist',
    assetsDir: 'assets',
    sourcemap: false,
  },
});
```

Create `apps/desktop/vitest.config.ts`:

```ts
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'jsdom',
    globals: false,
  },
});
```

Create `apps/desktop/index.html`:

```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Zen Workbench</title>
  </head>
  <body class="bg-slate-50 text-slate-900 antialiased">
    <div id="root"></div>
    <script type="module" src="/src/main.tsx"></script>
  </body>
</html>
```

Create `apps/desktop/src/styles.css` (explicitly scans `packages/ui/src` for Tailwind v4 utility classes!):

```css
@import "tailwindcss";
@source "../../../packages/ui/src";
```

Create `apps/desktop/src/vite-env.d.ts`:

```ts
/// <reference types="vite/client" />
```

Add convenience scripts to root `package.json`:

```json
    "desktop:dev": "pnpm --filter @zen-agent/workbench-desktop dev",
    "desktop:build:ui": "pnpm --filter @zen-agent/workbench-desktop build",
```

**Step 2: Install workspace dependencies**

Run: `pnpm install` (note on Windows: run outside sandbox per pnpm rule)
Expected: lockfile updated cleanly with `@tauri-apps/api` and `@tauri-apps/plugin-dialog` installed solely under `apps/desktop` (NOT `packages/sdk`, `packages/ui`, or `apps/web`).

**Step 3: Verify `typecheck` passes on scaffold**

Run: `pnpm --filter @zen-agent/workbench-desktop typecheck`
Expected: PASS (exit 0).

**Step 4: Commit**

```bash
git add apps/desktop/package.json apps/desktop/tsconfig.json apps/desktop/vite.config.ts apps/desktop/vitest.config.ts apps/desktop/index.html apps/desktop/src/styles.css apps/desktop/src/vite-env.d.ts package.json pnpm-lock.yaml
git commit -m "chore(desktop): scaffold @zen-agent/workbench-desktop Vite 6 + Tailwind v4 package"
```

---

### Task 2: `src/desktop/bridge.ts` — Typed M2 Bridge, Error Normalizer & Reactive Registry Builder

**Files:**
- Create: `apps/desktop/src/desktop/bridge.ts`
- Create: `apps/desktop/tests/bridge.test.ts`

**Step 1: Write the failing unit tests**

Create `apps/desktop/tests/bridge.test.ts` testing:
1. `normalizeDesktopError`:
   - Passes through structured `DesktopErrorPayload` (`{ code, message, retryable, details }`);
   - Wraps plain `Error` / string / unknown values into `{ code: 'desktop.unknown', message, retryable: true, details: null }`;
   - Recognizes non-retryable fail-closed codes (`isFailClosedCode('desktop.team_enforced') === true`, `isFailClosedCode('desktop.invalid_service_config') === true`, `isFailClosedCode('desktop.local_workbench_disabled') === true`, `isFailClosedCode('desktop.non_loopback_config') === true`, `isFailClosedCode('desktop.discovery_invalid') === true`, `isFailClosedCode('desktop.discovery_oversized') === true`, `isFailClosedCode('desktop.sidecar_missing') === true`).
2. `buildInstanceRegistry(recentWorkspaces, activeInstanceId)`:
   - Registers every recent workspace with `buildTauriInstanceBaseUrl(r.instance_id)` and `bearerToken: ''` (zero token!);
   - Sets active instance to `activeInstanceId` (even if `recentWorkspaces` didn't contain it yet, falls back safely);
   - Returns a fresh `AgentInstanceRegistry` instance on every call (so `useWorkbenchStore.setState({ registry })` triggers reactive re-renders in `WorkbenchHeader`).
3. `createDesktopBridgeFromPrimitives({ invoke, createChannel, listen, pickDirectory })`:
   - Verifies exact Tauri v2 command names and `camelCase` arg keys:
     - `bootstrap()` -> `invoke('desktop_bootstrap')`
     - `openWorkspace(path)` -> `invoke('desktop_open_workspace', { path })`
     - `switchWorkspace(instanceId)` -> `invoke('desktop_switch_workspace', { instanceId })`
     - `restartWorkspace(instanceId)` -> `invoke('desktop_restart_workspace', { instanceId })`
     - `listWorkspaces()` -> `invoke('desktop_list_workspaces')`
     - `removeRecentWorkspace(instanceId)` -> `invoke('desktop_remove_recent_workspace', { instanceId })`
   - Verifies `onSidecarStatus`, `onRequestOpenFolder`, `onRequestSwitchWorkspace` subscribe to `desktop://sidecar-status`, `desktop://request-open-folder`, `desktop://request-switch-workspace` and return unlisten functions.

**Step 2: Run test to verify failure**

Run: `pnpm --filter @zen-agent/workbench-desktop test -- tests/bridge.test.ts`
Expected: FAIL because `src/desktop/bridge.ts` does not exist.

**Step 3: Implement `apps/desktop/src/desktop/bridge.ts`**

Export:
- All wire types from §0 (`SidecarMode`, `SidecarSummaryDto`, `RecentWorkspaceDto`, `WorkspaceReadyPayload`, `DesktopBootstrapPayload`, `WorkspaceListPayload`, `DesktopErrorPayload`, `SidecarStatusEvent`)
- `UnlistenFn = () => void`
- `DesktopHostBridge` interface:
  ```ts
  export interface DesktopHostBridge {
    readonly invoke: TauriInvokeFn;
    readonly createChannel: <T>() => TauriChannelLike<T>;
    bootstrap(): Promise<DesktopBootstrapPayload>;
    openWorkspace(path: string): Promise<WorkspaceReadyPayload>;
    switchWorkspace(instanceId: string): Promise<WorkspaceReadyPayload>;
    restartWorkspace(instanceId: string): Promise<WorkspaceReadyPayload>;
    listWorkspaces(): Promise<WorkspaceListPayload>;
    removeRecentWorkspace(instanceId: string): Promise<void>;
    pickWorkspaceFolder(): Promise<string | null>;
    onSidecarStatus(handler: (event: SidecarStatusEvent) => void): Promise<UnlistenFn>;
    onRequestOpenFolder(handler: () => void): Promise<UnlistenFn>;
    onRequestSwitchWorkspace(handler: (instanceId: string) => void): Promise<UnlistenFn>;
  }
  ```
- `createDesktopBridgeFromPrimitives(...)` (pure, testable factory)
- `createTauriDesktopBridge()` (wires `@tauri-apps/api/core` `invoke` & `Channel`, `@tauri-apps/api/event` `listen`, and `@tauri-apps/plugin-dialog` `open({ directory: true, multiple: false, title: 'Open Workspace Folder' })`)
- `normalizeDesktopError(err: unknown): DesktopErrorPayload`
- `isFailClosedCode(code: string): boolean`
- `buildInstanceRegistry(recent: RecentWorkspaceDto[], activeInstanceId: string | null): AgentInstanceRegistry`

**Step 4: Run test to verify pass**

Run: `pnpm --filter @zen-agent/workbench-desktop test -- tests/bridge.test.ts`
Expected: PASS.

**Step 5: Commit**

```bash
git add apps/desktop/src/desktop/bridge.ts apps/desktop/tests/bridge.test.ts
git commit -m "feat(desktop): add typed Tauri desktop bridge, error normalizer, and registry builder"
```

---

### Task 3: `DesktopLoadingView.tsx` & `DesktopErrorView.tsx` (Zero-Flash Boot & Fail-Closed Recovery UI)

**Files:**
- Create: `apps/desktop/src/desktop/DesktopLoadingView.tsx`
- Create: `apps/desktop/src/desktop/DesktopErrorView.tsx`
- Create: `apps/desktop/tests/error_view.test.tsx`

**Step 1: Write the failing tests**

Create `apps/desktop/tests/error_view.test.tsx` testing:
1. `DesktopLoadingView` renders loading indicator with workspace label/message (`Starting Zen Workbench…` / `Switching to <label>…`) and NEVER renders any password/token input.
2. `DesktopErrorView` renders specialized human-readable titles & guidance for:
   - `desktop.team_enforced` (Fail-Closed badge, explains `auth.mode = local_dev_single_user` & no Feishu required, hides "Retry" since non-retryable, offers **Open Folder…** and recent workspace buttons);
   - `desktop.invalid_service_config` / `desktop.local_workbench_disabled` / `desktop.non_loopback_config` / `desktop.discovery_invalid` / `desktop.discovery_oversized`;
   - `desktop.sidecar_exited` / `desktop.sidecar_start_timeout` / `desktop.unauthenticated` (shows collapsible redacted diagnostic `details` when present, plus **Retry / Restart Engine** button calling `onRetry`, **Open Folder…** calling `onOpenFolder`, and clicking a recent workspace calls `onSelectWorkspace(instanceId)`).
3. Asserts `DesktopErrorView` never renders `<input type="password">` or asks the user to paste a `bootstrap_token`.

**Step 2: Run test to verify failure**

Run: `pnpm --filter @zen-agent/workbench-desktop test -- tests/error_view.test.tsx`
Expected: FAIL because components do not exist.

**Step 3: Implement `DesktopLoadingView.tsx` and `DesktopErrorView.tsx`**

- `DesktopLoadingView`: clean centered card (`data-testid="desktop-loading-view"`) with subtle spinner, title, and subtitle (e.g., workspace path).
- `DesktopErrorView`: clean centered card (`data-testid="desktop-error-view"`) displaying:
  - Severity badge (`Fail-Closed Policy` for non-retryable policy/config errors vs `Engine Recovery` for retryable runtime/crash errors)
  - Clear heading & remediation copy per `error.code`
  - Error code pill (`font-mono`) + message
  - Collapsible `<details>` diagnostic block when `error.details` is non-empty
  - Action buttons: **Retry / Restart Engine** (when `error.retryable` and `onRetry` provided), **Open Another Folder…**, and clickable recent workspace list (excluding the failed workspace if desired, or marking it clearly).

**Step 4: Run test to verify pass**

Run: `pnpm --filter @zen-agent/workbench-desktop test -- tests/error_view.test.tsx`
Expected: PASS.

**Step 5: Commit**

```bash
git add apps/desktop/src/desktop/DesktopLoadingView.tsx apps/desktop/src/desktop/DesktopErrorView.tsx apps/desktop/tests/error_view.test.tsx
git commit -m "feat(desktop): add DesktopLoadingView and fail-closed DesktopErrorView"
```

---

### Task 4: `workspacePlugin.tsx` — `WorkbenchHostPlugin` Native Header Actions (Open Folder, Engine Badge, Restart & Recent Management)

**Files:**
- Create: `apps/desktop/src/desktop/workspacePlugin.tsx`
- Create: `apps/desktop/tests/workspace_plugin.test.tsx`

**Step 1: Write the failing tests**

Create `apps/desktop/tests/workspace_plugin.test.tsx` testing:
1. `createDesktopWorkspacePlugin(...)` returns a valid `WorkbenchHostPlugin` (`id: 'zen-desktop-workspace'`, `headerActions`).
2. Rendering `plugin.headerActions()` displays:
   - **"Open Folder"** button (`aria-label="Open Workspace Folder"`) -> clicking invokes `onOpenFolder()`;
   - **Engine status badge** showing mode (`Managed` vs `External`) and managed count (`1/2`), with `title` tooltip containing the workspace `path`;
   - **Workspace controls menu/popover** (or inline compact controls):
     - **"Restart Engine"** button (labeled `"Reconnect"` when `mode === 'attached_external'`, `"Restart Engine"` when `mode === 'managed'`) -> calls `onRestartWorkspace()`;
     - Recent workspaces list with a **"Remove"** button for non-active workspaces -> calls `onRemoveRecent(instanceId)`;
     - Displays an inline non-blocking error banner/message if `onRemoveRecent` rejects with `desktop.busy` ("Workspace is busy. Retry removal when idle.").

**Step 2: Run test to verify failure**

Run: `pnpm --filter @zen-agent/workbench-desktop test -- tests/workspace_plugin.test.tsx`
Expected: FAIL.

**Step 3: Implement `apps/desktop/src/desktop/workspacePlugin.tsx`**

Use compact Tailwind controls matching `WorkbenchHeader`'s `h-12 text-xs` visual language (`FolderOpen`, `RefreshCw`, `Server`, `Trash2` from `lucide-react`) with clean accessible `aria-label`s and `data-testid`s.

**Step 4: Run test to verify pass**

Run: `pnpm --filter @zen-agent/workbench-desktop test -- tests/workspace_plugin.test.tsx`
Expected: PASS.

**Step 5: Commit**

```bash
git add apps/desktop/src/desktop/workspacePlugin.tsx apps/desktop/tests/workspace_plugin.test.tsx
git commit -m "feat(desktop): implement WorkbenchHostPlugin header actions for workspace management"
```

---

### Task 5: `DesktopApp.tsx` & `main.tsx` — Zero-Change `<ZenWorkbenchApp />` Coordinator & Full Regression Suite

**Files:**
- Create: `apps/desktop/src/DesktopApp.tsx`
- Create: `apps/desktop/src/main.tsx`
- Create: `apps/desktop/tests/desktop_app.test.tsx`

**Step 1: Write the failing comprehensive integration tests (`tests/desktop_app.test.tsx`)**

Create a rich jsdom integration test harness using REAL `<ZenWorkbenchApp />`, REAL `useWorkbenchStore`, REAL `TauriIpcTransport`, REAL `WorkbenchClient`, REAL `AgentInstanceRegistry`, and a programmable mock `DesktopHostBridge` simulating two distinct workspaces (`ws_alpha` & `ws_beta` with different sessions, different MCP servers, different memories, and different ops metrics!). Test ALL 7 critical scenarios:

1. **Zero-friction bootstrap & zero `ConnectUnlockView` flash**:
   - Render `<DesktopApp bridge={mockBridge} />`;
   - Initially shows `desktop-loading-view` (never `ConnectUnlockView` / no password input);
   - Resolves `desktop_bootstrap` + `/capabilities` + `/sessions` -> mounts `<ZenWorkbenchApp />` showing `ws_alpha` session, MCP server `alpha-mcp`, and top-bar `Workbench Instance` `<select>`;
   - Verify `localStorage`, `sessionStorage`, DOM text, and `bridge.invoke` call logs contain ZERO tokens.
2. **Workspace switch via `WorkbenchHeader` built-in `<select>` — ZERO cross-workspace data leakage in `McpPanel`, `OpsAndMetricsPanel`, `MemoryPanel`**:
   - Open the `MCP` inspector tab -> verify `alpha-mcp` is displayed;
   - Open the `Memory & Ops` tab -> verify `alpha-memory` is displayed;
   - Switch `<select aria-label="Workbench Instance">` from `ws_alpha` to `ws_beta`;
   - Assert old SSE stream receives `workbench_close_sse`, `desktop_switch_workspace({ instanceId: 'ws_beta' })` is called, `<ZenWorkbenchApp />` remounts with new `key` & new `WorkbenchClient`, and `MCP` / `Memory & Ops` tabs show ONLY `beta-mcp` / `beta-memory` with zero `alpha-*` leakage!
3. **Rapid A → B → C switching epoch guard (no stale overwrite)**:
   - Trigger switch to `ws_beta` (slow promise) and immediately trigger switch to `ws_gamma` (fast promise);
   - Resolve `ws_gamma` first, then resolve stale `ws_beta` -> verify `ws_gamma` remains active and `ws_beta`'s stale transport was marked superseded and never clobbered the store!
4. **Runtime 401 & startup Fail-Closed (`team_enforced`) never expose `ConnectUnlockView`**:
   - When `desktop_bootstrap` rejects with `{ code: 'desktop.team_enforced', message: '...', retryable: false }` -> renders `desktop-error-view` with Fail-Closed guidance, zero `ConnectUnlockView`;
   - When an active workspace encounters `401 workbench.unauthenticated` -> transitions to `desktop-error-view` with Retry / Restart action, zero `ConnectUnlockView`.
5. **Sidecar crash event (`desktop://sidecar-status` `status: 'crashed'`) & one-click Restart recovery**:
   - Emit `{ instance_id: 'ws_alpha', mode: 'stopped', status: 'crashed', message: 'exit 1', sidecar_summary: ... }`;
   - Verify `DesktopApp` transitions to `desktop-error-view` showing `exit 1`; clicking **Restart Engine** calls `desktop_restart_workspace({ instanceId: 'ws_alpha' })` and returns to `ready`.
6. **Tray events (`desktop://request-open-folder` & `desktop://request-switch-workspace`)**:
   - Emit `desktop://request-open-folder` -> invokes `pickWorkspaceFolder()` -> calls `desktop_open_workspace({ path })` -> activates new workspace;
   - Emit `desktop://request-switch-workspace` with `{ instance_id: 'ws_beta' }` -> executes epoch-guarded switch to `ws_beta`.
7. **Non-disruptive recent-workspace removal updates `WorkbenchHeader` `<select>` without closing active SSE**:
   - Remove inactive `ws_beta` via `workspacePlugin` -> calls `desktop_remove_recent_workspace({ instanceId: 'ws_beta' })` -> `WorkbenchHeader` `<select>` drops `ws_beta` immediately while `ws_alpha`'s SSE stream stays open (zero `workbench_close_sse` calls!).

**Step 2: Run test to verify failure**

Run: `pnpm --filter @zen-agent/workbench-desktop test -- tests/desktop_app.test.tsx`
Expected: FAIL because `src/DesktopApp.tsx` does not exist yet.

**Step 3: Implement `apps/desktop/src/DesktopApp.tsx` and `apps/desktop/src/main.tsx`**

Key implementation invariants in `DesktopApp.tsx`:
- `resetWorkbenchStore()` synchronously calls `stopEventStream()` and resets every workspace/session field of `useWorkbenchStore` (`connected: false`, `authNotice: null`, `bannerError: null`, `sseStatus: 'idle'`, `capabilities: null`, `providerStatus: null`, `providerModels: null`, `providerProfiles: null`, `sessions: []`, `activeSessionId: null`, `activeSession: null`, `transcript: []`, `streamState: createInitialSessionStreamState()`, `pendingApprovals: []`, `pendingInteraction: null`, `shellRuns: null`, `programRuns: []`, `skillCatalog: []`, `sessionSkills: null`).
- `retireCurrentTransport()` calls `transportRef.current?.markSuperseded()` and sets `transportRef.current = null`.
- `activatePayload(epoch, readyPayload)`:
  1. Checks `epoch === switchEpochRef.current`;
  2. Creates fresh `TauriIpcTransport` with `invoke`, `createChannel`, `onInstanceChange`, `onUnauthorized`;
  3. Creates fresh `WorkbenchClient(transport)` and `registry = buildInstanceRegistry(readyPayload.recent_workspaces, readyPayload.instance_id)`;
  4. Calls `useWorkbenchStore.getState().initClient(client, registry)` and `await useWorkbenchStore.getState().connectWithCredentials({ baseUrl: buildTauriInstanceBaseUrl(readyPayload.instance_id), bearerToken: '' })`;
  5. Re-checks `epoch === switchEpochRef.current` (if superseded, calls `transport.markSuperseded()` and returns);
  6. If `!ok` or `!useWorkbenchStore.getState().connected`, transitions to `phase = 'error'` with `DesktopErrorPayload` (never leaving `phase = 'ready'` while `connected === false`);
  7. Sets `activeWorkspace`, `recentWorkspaces`, `sidecarSummary`, `activeClient`, `initialRegistryForMount` (kept stable for `<ZenWorkbenchApp registry={...} />` prop so non-switching registry clones via `useWorkbenchStore.setState({ registry: cloned })` do NOT re-trigger `ZenWorkbenchApp`'s `useEffect`!), `renderKey = `${readyPayload.instance_id}:${epoch}``, and `phase = 'ready'`.
- Subscribes to `useWorkbenchStore((s) => s.connected)`: if `phase === 'ready' && !storeConnected`, immediately transitions to `phase = 'error'` with `code: 'desktop.unauthenticated'` (guaranteeing `<ConnectUnlockView />` can never surface).
- Mounts `<ZenWorkbenchApp key={renderKey} client={activeClient} registry={mountRegistry} plugins={plugins} />` (NO `initialCredentials` prop!).
- Subscribes to `bridge.onSidecarStatus`, `bridge.onRequestOpenFolder`, `bridge.onRequestSwitchWorkspace` in `useEffect` with clean unlisten teardown on unmount.

Create `apps/desktop/src/main.tsx`:
```tsx
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { DesktopApp } from './DesktopApp.js';
import { createTauriDesktopBridge } from './desktop/bridge.js';
import './styles.css';

const bridge = createTauriDesktopBridge();

const rootEl = document.getElementById('root');
if (!rootEl) {
  throw new Error('Missing #root element');
}

createRoot(rootEl).render(
  <StrictMode>
    <DesktopApp bridge={bridge} />
  </StrictMode>
);
```

**Step 4: Run tests to verify pass**

Run: `pnpm --filter @zen-agent/workbench-desktop test`
Expected: PASS (all `bridge`, `error_view`, `workspace_plugin`, and `desktop_app` tests green).

**Step 5: Commit**

```bash
git add apps/desktop/src/DesktopApp.tsx apps/desktop/src/main.tsx apps/desktop/tests/desktop_app.test.tsx
git commit -m "feat(desktop): implement DesktopApp thin shell with zero-change ZenWorkbenchApp integration"
```

---

### Task 6: M3 Full Monorepo + Desktop Build Verification & Red-Line Audit

**Files:**
- Verify only (no edits unless a check fails)

**Step 1: Run full TypeScript, Vitest, Vite production build, contract, and Rust checks**

Run:
```bash
pnpm check:contract && pnpm typecheck && pnpm test && pnpm test:scripts && pnpm --filter @zen-agent/workbench-desktop build && pnpm desktop:test:rust
```
Expected:
- `check:contract`: `Contract OK: 45 paths / 47 operations`
- `typecheck`: `@zen-agent/workbench-sdk`, `@zen-agent/workbench-ui`, `@zen-agent/workbench-web`, `@zen-agent/workbench-desktop` all exit 0
- `test`: all Vitest suites across `sdk`, `ui`, `web`, and `desktop` pass
- `desktop build`: produces `apps/desktop/dist/index.html` + `assets/*.css` (verify Tailwind classes from `packages/ui` are present in built CSS!)
- `desktop:test:rust`: all 58+ Rust tests pass

**Step 2: Verify zero-modification red lines (`packages/ui`, `apps/web`) and zero Tauri dependency leakage into `packages/sdk` / `packages/ui` / `apps/web`**

Run:
```bash
git diff --stat 9c17522..HEAD -- packages/ui apps/web
```
Expected: empty output (0 lines changed in `packages/ui` and `apps/web`).

**Step 3: Verify clean working tree and atomic M3 commit history**

Run:
```bash
git status && git log 9c17522..HEAD --oneline
```
Expected: clean working tree with clean, focused M3 commits ready for M4 packaging & smoke acceptance.
