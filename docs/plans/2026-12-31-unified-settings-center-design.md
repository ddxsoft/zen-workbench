# Unified Settings Center Design (Web & Desktop)

**Date:** 2026-12-31  
**Status:** Validated  
**Scope:** `@zen-agent/workbench-sdk`, `@zen-agent/workbench-ui`, `@zen-agent/workbench-web`, `@zen-agent/workbench-desktop`

## 1. Goal & Strategy

Provide a single, unified **Settings Center** shared across Web (`apps/web`) and Desktop (`apps/desktop`) covering general preferences and UI theme, LLM provider/model control, web search, **ZenKB** knowledge base, skills, MCP servers, security/ops, and desktop workspace controls.

### Phased Evolution Strategy (Approach A)
1. **Immediate delivery inside `zen-workbench`:**
   - Build a shared dual-pane Settings Modal in `packages/ui` automatically inherited by both Web and Desktop.
   - Deliver a full Light / Dark / System theme engine and local preference store across UI components and host shells.
   - Wire all capabilities already supported by `zen.workbench/v1` (45 paths / 47 ops) to real API mutations.
   - Render capability-gated configuration editors with structured snippet export (JSON / TOML) for backend write features not yet shipped in `zen-agent` (`zen-personal`).
2. **Backend alignment:**
   - Preserve 100% compatibility with `contracts/workbench-v1.openapi.json` (`pnpm check:contract` stays green).
   - Publish a concrete backend extension draft in [2026-12-31-workbench-settings-api-draft.md](../specs/2026-12-31-workbench-settings-api-draft.md) so `zen-agent` can implement write endpoints and flip capability flags without reworking the UI.

## 2. Architecture & Package Topology

```
packages/sdk
  └── src/types/common.ts
        └── Optional forward-compatible feature flags on WorkbenchFeatureFlags
            (provider_config_write?, web_search_config?, zenkb_config?,
             skills_config_write?, mcp_config_write?)

packages/ui
  ├── src/store/preferencesStore.ts
  │     ├── Theme ('light' | 'dark' | 'system') + resolvedTheme + matchMedia listener
  │     ├── Font size ('sm' | 'md' | 'lg'), density ('comfortable' | 'compact')
  │     ├── Composer shortcut ('enter' | 'mod+enter'), default inspector visibility
  │     └── Safe localStorage persistence + validated JSON import/export + reset
  ├── src/plugins/types.ts
  │     └── Extend WorkbenchHostPlugin with optional settingsSections[]
  ├── src/features/settings/
  │     ├── SettingsDialog.tsx               (Dual-pane modal, Esc / Ctrl+, / Cmd+,)
  │     ├── components/
  │     │     ├── CapabilityBadge.tsx        (Live / Engine-gated status pill)
  │     │     └── ConfigSnippetCard.tsx      (JSON/TOML generator + copy + download)
  │     └── sections/
  │           ├── AppearanceSettingsSection.tsx
  │           ├── LlmSettingsSection.tsx
  │           ├── WebSearchSettingsSection.tsx
  │           ├── ZenKbSettingsSection.tsx
  │           ├── SkillsSettingsSection.tsx
  │           ├── McpSettingsSection.tsx
  │           └── SecurityOpsSettingsSection.tsx
  └── src/styles.css
        └── Tailwind v4 @custom-variant dark + density/font-size CSS custom properties

apps/web
  └── index.html (pre-paint theme bootstrap script) + inherits ZenWorkbenchApp settings

apps/desktop
  ├── index.html (pre-paint theme bootstrap script)
  ├── src/desktop/workspacePlugin.tsx (injects "Desktop & Workspace" settings section)
  └── src/desktop/{DesktopLoadingView,DesktopErrorView}.tsx (dark theme support)
```

## 3. Settings Center Information Architecture

Triggered from a Settings button in `WorkbenchHeader` and keyboard shortcut `Ctrl+,` / `Cmd+,`. Uses a dual-pane modal (`max-w-4xl`, `h-[min(82vh,720px)]`) with left grouped navigation and right scrollable content.

### Group 1 — General
1. **Appearance & General** *(Live, local persistence)*
   - Theme mode (`Light`, `Dark`, `System`) with instant live preview.
   - Message & code font size (`Small`, `Default`, `Large`).
   - Layout density (`Comfortable`, `Compact`).
   - Submit shortcut (`Enter` to send vs `Ctrl/Cmd + Enter` to send) wired directly into `TurnComposer`.
   - Default inspector open state.
   - Preferences backup: Export JSON, Import JSON (schema-validated), Reset to defaults.

### Group 2 — Model & Capabilities
2. **LLM & Providers** *(Hybrid: live switching + gated profile editor)*
   - **Live:** Current active provider, profile, model, redacted base URL, latest check status; instant Profile switching (`switchProviderProfile`) and Model switching (`switchProviderModel`); full model capability list (tools, streaming, max context units).
   - **Capability-gated (`provider_config_write`):** Structured form for Provider Profile definition (profile name, provider type, base URL, API key env var name, model IDs). Generates copyable JSON/TOML profile config snippet when engine write support is disabled.
3. **Web Search** *(Capability-gated: `web_search_config`)*
   - Structured form: enabled toggle, engine provider (`tavily`, `brave`, `serper`, `searxng`, `custom`), endpoint URL, API key env var name, max results, safe search level, allowed/blocked domains.
   - Real-time JSON/TOML config snippet generator and copy/export actions.
4. **Knowledge Base (ZenKB)** *(Hybrid: ZenKB config gated by `zenkb_config` + live Scoped Memory summary)*
   - **ZenKB HTTP Service Config:** Enabled toggle, ZenKB Base URL, auth mode (`bearer_env` / `api_key_header_env` / `none`), secret env var name (e.g. `ZENKB_API_KEY`), default knowledge base / collection IDs, retrieval mode (`hybrid` / `vector` / `keyword`), Top-K, similarity score threshold, request timeout, citation display toggle, connectivity test trigger (enabled when `zenkb_config` is active), and config snippet export.
   - **Workspace Memory Quick Access (Live):** Displays current workspace Scoped Memory count and a direct jump button to the Memory & Ops inspector panel, clarifying the distinction between ZenKB external knowledge bases and Agent Scoped Memory.
5. **Skills** *(Hybrid: live catalog & session management + gated skill directory config)*
   - **Live:** Workspace skill catalog with version/stage badges, one-click refresh (`listSkillCatalog({ refresh: true })`), and active session attached skills with detach controls.
   - **Capability-gated (`skills_config_write`):** Additional skill scan directories and default attach policy config preview + snippet export.
6. **MCP Servers** *(Hybrid: live inspection/check/grant revocation + gated server TOML builder)*
   - **Live:** List configured servers (`listMcpServers`), transport/risk/grant status badges, health check (`checkMcpServer`), inspect & revoke tool grants (`listMcpGrants`, `revokeMcpToolGrant`, `revokeMcpServerGrants`).
   - **Capability-gated (`mcp_config_write`):** Guided builder for `stdio` and remote `http`/`sse` MCP servers that outputs valid `.zen-agent/mcp/<server_id>.toml` snippets for immediate copy/download.

### Group 3 — Security, Ops & Host
7. **Security & Ops** *(Live)*
   - Remembered approvals list with one-click revoke (`listRememberedApprovals`, `revokeRememberedApproval`).
   - Read-only Shell ExecPolicy digest (`getOpsExecpolicy`).
   - Engine Capabilities matrix (`capabilities.features`) showing exactly which features the connected `zen-personal` engine exposes.
8. **Desktop & Workspace** *(Injected only in `apps/desktop` via `WorkbenchHostPlugin.settingsSections`)*
   - Active workspace name & absolute path, engine mode (`Managed` vs `External`), managed pool usage (`count/max`), `Open Folder` and `Restart Engine` / `Reconnect` actions, and recent workspace removal.

## 4. Theme System, Persistence & Security Boundaries

### Theme Engine
- Enable class/attribute-based dark mode in Tailwind v4:
  ```css
  @custom-variant dark (&:where([data-zen-theme="dark"], [data-zen-theme="dark"] *));
  ```
- Root attributes: `data-zen-theme="light|dark"`, `data-zen-density="comfortable|compact"`, `data-zen-font-size="sm|md|lg"`.
- **Standalone Web & Desktop:** Apply resolved theme to `document.documentElement` and bootstrap synchronously in `index.html` before React mounts to prevent light-mode flash.
- **Embedded `<ZenCopilotPanel embedded />`:** Scope `data-zen-theme` strictly to the panel root container without mutating the host document, with an optional `theme?: ThemeMode` prop override for host apps.

### Persistence & Validation
- Key: `zen-workbench:preferences:v1` in `localStorage`.
- All storage reads/writes wrapped in `try/catch`; unknown keys stripped and invalid enum values fall back safely to defaults.
- Imported preference JSON validated before state replacement; invalid files display an inline alert inside the Settings dialog without mutating current preferences.

### Security Boundaries
- **Zero plaintext secrets in browser storage or exports:** Preferences storage and exported config snippets never persist raw API keys or bearer tokens. Snippet builders default to environment variable references (e.g. `OPENAI_API_KEY`, `ZENKB_API_KEY`, `TAVILY_API_KEY`) and explicitly advise managing secrets through environment variables or the engine's credential store.
- **Isolated error handling:** Live API actions inside the Settings dialog maintain local busy/error states, handle `409 Conflict` gracefully, and route `401` through the existing store auth handler.

## 5. Verification Plan

- **Contract integrity:** `pnpm check:contract` passes unchanged.
- **SDK & UI unit/component tests (Vitest):**
  - `preferencesStore`: light/dark/system resolution, `matchMedia` updates, corrupted storage recovery, JSON import/export validation, reset.
  - `SettingsDialog` & sections: modal open/close (`Esc`, `Ctrl+,`), navigation, live provider/model switching, skill refresh, MCP check/grant revoke, approval revoke, ZenKB/Web Search/MCP TOML snippet generation.
  - `TurnComposer`: honors `submitShortcut` preference (`enter` vs `mod+enter`).
  - `ZenCopilotPanel`: scoped theme attribute isolation and explicit `theme` prop override.
- **Desktop tests (Vitest):**
  - `workspacePlugin`: renders Desktop & Workspace section inside SettingsDialog and wires restart/open/remove actions.
  - `DesktopApp` / loading / error views render cleanly under dark mode.
- **Full workspace gates:** `pnpm build`, `pnpm typecheck`, `pnpm test`, `pnpm test:scripts`.
