# zen-workbench

Standalone personal workbench & reusable multi-agent UI foundation for `zen-agent` (`zen.workbench/v1`, 42 paths / 44 operations).

## Workspace Topology

- `contracts/workbench-v1.openapi.json` — Synced & SHA-256 verified against `zen-agent/docs/contracts/workbench-v1.openapi.json`
- `packages/sdk` (`@zen-agent/workbench-sdk`) — Typed 44-operation client, Tauri-ready `WorkbenchTransport`, `BrowserFetchTransport`, SSE parser & deterministic reducer, `AgentInstanceRegistry`
- `packages/ui` (`@zen-agent/workbench-ui`) — `<ZenWorkbenchApp />`, `<ZenCopilotPanel />`, `WorkbenchHostPlugin` slots, XSS-safe Markdown, and full workbench feature panels
- `apps/web` (`@zen-agent/workbench-web`) — Standalone Vite 6 SPA (`/` and top-level `/embed` route) building pure static `dist/` for `zen-personal` `[local_workbench].static_dir`
