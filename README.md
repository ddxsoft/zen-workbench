# zen-workbench

Standalone personal workbench & reusable multi-agent UI foundation for `zen-agent` (`zen.workbench/v1`, 45 paths / 47 operations).

## Workspace Topology

- `contracts/workbench-v1.openapi.json` — Synced & SHA-256 verified against `zen-agent/docs/contracts/workbench-v1.openapi.json`
- `packages/sdk` (`@zen-agent/workbench-sdk`) — Typed 47-operation client, Tauri-ready `WorkbenchTransport`, `BrowserFetchTransport`, SSE parser & deterministic reducer, `AgentInstanceRegistry`
- `packages/ui` (`@zen-agent/workbench-ui`) — `<ZenWorkbenchApp />`, `<ZenCopilotPanel />`, `WorkbenchHostPlugin` slots, XSS-safe Markdown, and full workbench feature panels
- `apps/web` (`@zen-agent/workbench-web`) — Standalone Vite 6 SPA (`/` and top-level `/embed` route) building pure static `dist/` for `zen-personal` `[local_workbench].static_dir`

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
