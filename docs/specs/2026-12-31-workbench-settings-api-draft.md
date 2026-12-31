# Draft: `zen.workbench/v1` Backend Configuration API Extension

**Date:** 2026-12-31  
**Status:** Draft for `zen-agent` (`zen-personal`) alignment  
**Applies to:** `contracts/workbench-v1.openapi.json` (future minor extension; strictly additive & backward-compatible)

## 1. Purpose

Define the additive HTTP contract needed so `zen-workbench` (both Web and Desktop) can read, validate, test, and persist workspace/engine configurations managed by `zen-personal`:

1. LLM Provider Profiles
2. Web Search
3. ZenKB Knowledge Base (HTTP service)
4. Skills Discovery & Defaults
5. MCP Server Configurations

Until `zen-agent` implements these routes, `zen-workbench` detects their availability via `GET /api/workbench/v1/capabilities` feature flags and falls back to read-only inspection plus copyable JSON/TOML snippet generation.

## 2. Capability Flags (`GET /api/workbench/v1/capabilities`)

Extend `CapabilitiesResponse.features` with additive boolean flags (default `false` when omitted):

```json
{
  "features": {
    "provider_config_write": false,
    "web_search_config": false,
    "zenkb_config": false,
    "skills_config_write": false,
    "mcp_config_write": false
  }
}
```

## 3. Shared Security & Concurrency Rules

- **No plaintext secrets in responses:** `GET` and mutation responses MUST never return raw API keys or tokens. Return either `api_key_env` (preferred) or `{ "has_secret": true, "secret_hint": "sk-...89ab" }`.
- **Write-only secret fields:** Requests may accept `api_key_env` (env var name) or an optional write-only `api_key` when the engine stores secrets in a protected credential store. Omitting `api_key` on `PUT` preserves the existing stored secret; explicit `clear_secret: true` removes it.
- **Optimistic concurrency:** Every mutable config document carries an integer `revision`. `PUT` / `DELETE` accept `expected_revision` and return `409 Conflict` (`zen.workbench.error/v1`) on stale writes.
- **Atomic persistence & validation:** `zen-personal` validates URLs, loopback/SSRF rules, schema types, and path boundaries before atomically writing config files and hot-reloading runtime state.

---

## 4. Proposed Endpoints

### 4.1 LLM Provider Profiles (`provider_config_write`)

- **`PUT /api/workbench/v1/provider/profiles/{profile_name}`** — Create or update a provider profile.
  ```json
  {
    "expected_revision": 3,
    "provider": "openai_compatible",
    "base_url": "https://api.openai.com/v1",
    "api_key_env": "OPENAI_API_KEY",
    "default_model": "gpt-4.1",
    "models": [
      {
        "model": "gpt-4.1",
        "display_name": "GPT-4.1",
        "max_context_units": 128000,
        "supports_tools": true,
        "supports_streaming": true
      }
    ]
  }
  ```
- **`DELETE /api/workbench/v1/provider/profiles/{profile_name}?expected_revision=3`** — Remove a non-active profile (returns `409` if currently active unless reassigned).
- **`POST /api/workbench/v1/provider/profiles/{profile_name}/test`** — Run a lightweight connectivity & auth check and update `latest_check_status`.

### 4.2 Web Search (`web_search_config`)

- **`GET /api/workbench/v1/config/web-search`**
  ```json
  {
    "schema_version": "zen.workbench/v1",
    "revision": 1,
    "config": {
      "enabled": true,
      "provider": "tavily",
      "endpoint": "https://api.tavily.com",
      "api_key_env": "TAVILY_API_KEY",
      "has_secret": false,
      "max_results": 5,
      "safe_search": "moderate",
      "allowed_domains": [],
      "blocked_domains": []
    }
  }
  ```
- **`PUT /api/workbench/v1/config/web-search`** — Update web search config (with `expected_revision`).
- **`POST /api/workbench/v1/config/web-search/test`** — Execute a dry-run connectivity check against the configured search provider.

### 4.3 ZenKB Knowledge Base (`zenkb_config`)

- **`GET /api/workbench/v1/config/zenkb`**
  ```json
  {
    "schema_version": "zen.workbench/v1",
    "revision": 2,
    "config": {
      "enabled": true,
      "base_url": "http://127.0.0.1:8080",
      "auth_mode": "bearer_env",
      "api_key_env": "ZENKB_API_KEY",
      "has_secret": false,
      "default_kb_ids": ["engineering-docs"],
      "retrieval": {
        "mode": "hybrid",
        "top_k": 8,
        "score_threshold": 0.35,
        "timeout_ms": 10000,
        "include_citations": true
      }
    }
  }
  ```
- **`PUT /api/workbench/v1/config/zenkb`** — Validate & persist ZenKB service settings (with `expected_revision`).
- **`POST /api/workbench/v1/config/zenkb/test`** — Verify reachability, authentication, and server version of the configured ZenKB service.
- **`GET /api/workbench/v1/config/zenkb/collections`** — List available knowledge bases / collections from the connected ZenKB server so the UI can populate selectable `default_kb_ids`.

### 4.4 Skills Configuration (`skills_config_write`)

- **`GET /api/workbench/v1/config/skills`**
  ```json
  {
    "schema_version": "zen.workbench/v1",
    "revision": 1,
    "config": {
      "extra_dirs": [],
      "auto_refresh_catalog": true,
      "default_workspace_skills": []
    }
  }
  ```
- **`PUT /api/workbench/v1/config/skills`** — Update skill discovery paths and workspace defaults (with `expected_revision`; engine enforces workspace/home path allowlists).

### 4.5 MCP Server Configuration (`mcp_config_write`)

- **`PUT /api/workbench/v1/mcp/servers/{server_id}/config`** — Create or update `.zen-agent/mcp/{server_id}.toml` through the engine's validator.
  ```json
  {
    "expected_revision": 4,
    "display_name": "Filesystem Readonly",
    "transport": "stdio",
    "command": "npx",
    "args": ["-y", "@modelcontextprotocol/server-filesystem", "."],
    "env_vars": ["NODE_ENV"],
    "read_only": true,
    "enabled": true
  }
  ```
  For remote transports (`http` / `sse`), supply `url`, `header_envs`, and `network_scope` instead of `command`/`args`.
- **`DELETE /api/workbench/v1/mcp/servers/{server_id}/config?expected_revision=4`** — Remove an MCP server definition and revoke associated runtime handles.

## 5. Compatibility Notes

- Existing `zen-workbench` clients ignore unknown `capabilities.features` fields and continue operating against `zen.workbench/v1`.
- Once `zen-agent` ships any subset of the flags above, `zen-workbench` will sync `contracts/workbench-v1.openapi.json`, add the typed methods in `WorkbenchClient`, and unlock the corresponding Save / Test buttons in the Settings Center.
