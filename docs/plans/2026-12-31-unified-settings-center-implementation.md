# Unified Settings Center & Theme System Implementation Plan

**Design:** [2026-12-31-unified-settings-center-design.md](2026-12-31-unified-settings-center-design.md)  
**Backend API Draft:** [2026-12-31-workbench-settings-api-draft.md](../specs/2026-12-31-workbench-settings-api-draft.md)

**Goal:** Deliver a unified dual-pane Settings Center and Light/Dark/System theme system shared across `apps/web` and `apps/desktop` while keeping `zen.workbench/v1` contract compatibility and zero initial `localStorage` writes.

**Architecture:**
- `packages/sdk`: forward-compatible optional feature flags on `WorkbenchFeatureFlags`.
- `packages/ui`: independent `preferencesStore` (lazy `localStorage` persistence, schema validation, theme resolution), `WorkbenchHostPlugin.settingsSections` extension slot, dual-pane `SettingsDialog` with 7 built-in sections and secret-free JSON/TOML snippet generators, and Tailwind v4 `@custom-variant dark` theme adaptation across all core components.
- `apps/web` & `apps/desktop`: read-only pre-paint theme bootstrap in `index.html`, desktop `Desktop & Workspace` settings section injected via `workspacePlugin.tsx`, and dark mode support in desktop loading/error views.

## Tasks
1. **SDK Feature Flags (`packages/sdk/src/types/common.ts`)** — Add optional `provider_config_write`, `web_search_config`, `zenkb_config`, `skills_config_write`, `mcp_config_write`.
2. **Preferences Store (`packages/ui/src/store/preferencesStore.ts`)** — Theme (`light | dark | system`), font size (`sm | md | lg`), density (`comfortable | compact`), submit shortcut (`enter | mod+enter`), default inspector visibility, read-only load, validated JSON import/export, reset, and unit tests.
3. **Plugin Slot & Store State (`packages/ui/src/plugins/types.ts`, `packages/ui/src/store/workbenchStore.ts`)** — Add `settingsSections` plugin slot and `settingsOpen` / `activeSettingsSection` modal state.
4. **Settings Center & Generators (`packages/ui/src/features/settings/`)** — Pure JSON/TOML snippet generators (`configGenerators.ts`), `CapabilityBadge`, `ConfigSnippetCard`, 7 built-in sections (`Appearance`, `LLM & Providers`, `Web Search`, `ZenKB Knowledge Base`, `Skills`, `MCP Servers`, `Security & Ops`), and `SettingsDialog`.
5. **UI & Web Integration + Dark Theme** — Scoped `@custom-variant dark` in CSS entrypoints, read-only pre-paint script in `index.html`, header trigger & `Ctrl/Cmd+,`, IME-safe submit shortcut in `TurnComposer`, scoped theme isolation in `ZenCopilotPanel`, and `dark:` classes across all `packages/ui` components.
6. **Desktop Integration** — Inject `Desktop & Workspace` settings section in `workspacePlugin.tsx`, sync theme on `DesktopApp` mount, and adapt `DesktopLoadingView` / `DesktopErrorView` for dark mode.
7. **Tests & Verification Gates** — Add `preferences_store.test.ts` and `settings_dialog.test.tsx`, extend `workspace_plugin.test.tsx`, verify compiled `packages/ui/dist/styles.css` scoping, and run contract check, builds, typecheck, unit tests, and script tests.

## Verification Gates
- `node scripts/check-contract.mjs`
- `corepack pnpm --filter @zen-agent/workbench-sdk build`
- `corepack pnpm --filter @zen-agent/workbench-ui build`
- `corepack pnpm --filter @zen-agent/workbench-web build`
- `corepack pnpm --filter @zen-agent/workbench-desktop build`
- `corepack pnpm -r typecheck`
- `corepack pnpm -r test`
- `node --test scripts/*.test.mjs`
