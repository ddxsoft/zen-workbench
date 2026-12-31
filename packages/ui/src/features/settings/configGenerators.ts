export type SnippetFormat = 'json' | 'toml';

function tomlString(value: string): string {
  return JSON.stringify(value);
}

function tomlStringArray(items: string[]): string {
  return `[${items.map((item) => tomlString(item)).join(', ')}]`;
}

export function splitListInput(raw: string): string[] {
  return raw
    .split(/[\n,]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

export interface ProviderProfileDraft {
  profileName: string;
  provider: string;
  baseUrl: string;
  apiKeyEnv: string;
  defaultModel: string;
  models: string;
}

export function formatProviderProfileSnippet(
  draft: ProviderProfileDraft,
  format: SnippetFormat
): string {
  const models = splitListInput(draft.models);
  const payload = {
    profile_name: draft.profileName.trim() || 'custom',
    provider: draft.provider.trim() || 'openai_compatible',
    base_url: draft.baseUrl.trim(),
    api_key_env: draft.apiKeyEnv.trim() || 'OPENAI_API_KEY',
    default_model: draft.defaultModel.trim() || models[0] || '',
    models: models.length > 0 ? models : draft.defaultModel.trim() ? [draft.defaultModel.trim()] : [],
  };
  if (format === 'json') {
    return JSON.stringify({ provider_profiles: { [payload.profile_name]: payload } }, null, 2);
  }
  const lines = [
    `[provider_profiles.${/^[A-Za-z0-9_-]+$/.test(payload.profile_name) ? payload.profile_name : tomlString(payload.profile_name)}]`,
    `provider = ${tomlString(payload.provider)}`,
    `base_url = ${tomlString(payload.base_url)}`,
    `api_key_env = ${tomlString(payload.api_key_env)}`,
    `default_model = ${tomlString(payload.default_model)}`,
    `models = ${tomlStringArray(payload.models)}`,
  ];
  return lines.join('\n');
}

export interface WebSearchConfigDraft {
  enabled: boolean;
  provider: 'tavily' | 'brave' | 'serper' | 'searxng' | 'custom';
  endpoint: string;
  apiKeyEnv: string;
  maxResults: number;
  safeSearch: 'off' | 'moderate' | 'strict';
  allowedDomains: string;
  blockedDomains: string;
}

export function formatWebSearchSnippet(
  draft: WebSearchConfigDraft,
  format: SnippetFormat
): string {
  const payload = {
    enabled: draft.enabled,
    provider: draft.provider,
    endpoint: draft.endpoint.trim(),
    api_key_env: draft.apiKeyEnv.trim(),
    max_results: Math.max(1, Math.min(20, Math.round(draft.maxResults) || 5)),
    safe_search: draft.safeSearch,
    allowed_domains: splitListInput(draft.allowedDomains),
    blocked_domains: splitListInput(draft.blockedDomains),
  };
  if (format === 'json') {
    return JSON.stringify({ web_search: payload }, null, 2);
  }
  return [
    '[web_search]',
    `enabled = ${payload.enabled}`,
    `provider = ${tomlString(payload.provider)}`,
    `endpoint = ${tomlString(payload.endpoint)}`,
    `api_key_env = ${tomlString(payload.api_key_env)}`,
    `max_results = ${payload.max_results}`,
    `safe_search = ${tomlString(payload.safe_search)}`,
    `allowed_domains = ${tomlStringArray(payload.allowed_domains)}`,
    `blocked_domains = ${tomlStringArray(payload.blocked_domains)}`,
  ].join('\n');
}

export interface ZenKbConfigDraft {
  enabled: boolean;
  baseUrl: string;
  authMode: 'bearer_env' | 'bearer_secret' | 'none';
  apiKeyEnv: string;
  defaultKbIds: string;
  mode: 'hybrid' | 'vector' | 'keyword';
  topK: number;
  scoreThreshold: number;
  timeoutMs: number;
  includeCitations: boolean;
}

export function formatZenKbSnippet(draft: ZenKbConfigDraft, format: SnippetFormat): string {
  const kbIds = splitListInput(draft.defaultKbIds);
  const topK = Math.max(1, Math.min(20, Math.round(draft.topK) || 8));
  const scoreThreshold = Math.max(0, Math.min(1, Number(draft.scoreThreshold) || 0));
  const timeoutMs = Math.max(100, Math.min(60000, Math.round(draft.timeoutMs) || 10000));
  const payload = {
    enabled: draft.enabled,
    base_url: draft.baseUrl.trim(),
    auth_mode: draft.authMode,
    api_key_env:
      draft.authMode === 'bearer_env' ? draft.apiKeyEnv.trim() || 'ZENKB_API_KEY' : '',
    default_kb_ids: kbIds,
    retrieval: {
      mode: draft.mode,
      top_k: topK,
      score_threshold: Number(scoreThreshold.toFixed(2)),
      timeout_ms: timeoutMs,
      include_citations: draft.includeCitations,
    },
  };
  if (format === 'json') {
    return JSON.stringify({ zenkb: payload }, null, 2);
  }
  return [
    '[zenkb]',
    `enabled = ${payload.enabled}`,
    `base_url = ${tomlString(payload.base_url)}`,
    `auth_mode = ${tomlString(payload.auth_mode)}`,
    `api_key_env = ${tomlString(payload.api_key_env)}`,
    `default_kb_ids = ${tomlStringArray(payload.default_kb_ids)}`,
    '',
    '[zenkb.retrieval]',
    `mode = ${tomlString(payload.retrieval.mode)}`,
    `top_k = ${payload.retrieval.top_k}`,
    `score_threshold = ${payload.retrieval.score_threshold}`,
    `timeout_ms = ${payload.retrieval.timeout_ms}`,
    `include_citations = ${payload.retrieval.include_citations}`,
  ].join('\n');
}

export interface SkillsConfigDraft {
  extraDirs: string;
  autoRefreshCatalog: boolean;
  defaultWorkspaceSkills: string;
}

export function formatSkillsConfigSnippet(
  draft: SkillsConfigDraft,
  format: SnippetFormat
): string {
  const payload = {
    extra_dirs: splitListInput(draft.extraDirs),
    auto_refresh_catalog: draft.autoRefreshCatalog,
    default_workspace_skills: splitListInput(draft.defaultWorkspaceSkills),
  };
  if (format === 'json') {
    return JSON.stringify({ skills: payload }, null, 2);
  }
  return [
    '[skills]',
    `extra_dirs = ${tomlStringArray(payload.extra_dirs)}`,
    `auto_refresh_catalog = ${payload.auto_refresh_catalog}`,
    `default_workspace_skills = ${tomlStringArray(payload.default_workspace_skills)}`,
  ].join('\n');
}

export interface McpServerDraft {
  serverId: string;
  displayName: string;
  transport: 'stdio' | 'http' | 'sse';
  command: string;
  args: string;
  envVars: string;
  url: string;
  headerEnvs: string;
  networkScope: string;
  readOnly: boolean;
  enabled: boolean;
}

export function formatMcpServerToml(draft: McpServerDraft): string {
  const serverId = draft.serverId.trim() || 'custom_server';
  const lines = [
    `# .zen-agent/mcp/${serverId}.toml`,
    `server_id = ${tomlString(serverId)}`,
    `display_name = ${tomlString(draft.displayName.trim() || serverId)}`,
    `transport = ${tomlString(draft.transport)}`,
    `enabled = ${draft.enabled}`,
    `read_only = ${draft.readOnly}`,
  ];
  if (draft.transport === 'stdio') {
    lines.push(`command = ${tomlString(draft.command.trim())}`);
    lines.push(`args = ${tomlStringArray(splitListInput(draft.args))}`);
    lines.push(`env_vars = ${tomlStringArray(splitListInput(draft.envVars))}`);
  } else {
    lines.push(`url = ${tomlString(draft.url.trim())}`);
    lines.push(`header_envs = ${tomlStringArray(splitListInput(draft.headerEnvs))}`);
    if (draft.networkScope.trim()) {
      lines.push(`network_scope = ${tomlString(draft.networkScope.trim())}`);
    }
  }
  return lines.join('\n');
}
