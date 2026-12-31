import type { WORKBENCH_SCHEMA_VERSION } from './common.js';

export type WebSearchProvider = 'tavily';
export type WebSearchSafeSearch = 'off' | 'moderate' | 'strict';

export interface WebSearchConfigView {
  enabled: boolean;
  provider: WebSearchProvider | string;
  endpoint: string;
  api_key_env?: string | null;
  has_secret: boolean;
  secret_hint?: string | null;
  max_results: number;
  safe_search: WebSearchSafeSearch;
  allowed_domains: string[];
  blocked_domains: string[];
}

export interface WebSearchConfigResponse {
  schema_version: typeof WORKBENCH_SCHEMA_VERSION;
  revision: number;
  config: WebSearchConfigView;
  hot_reloaded?: boolean;
}

export interface UpdateWebSearchConfigRequest {
  expected_revision: number;
  enabled: boolean;
  provider: WebSearchProvider;
  endpoint: string;
  api_key_env?: string | null;
  api_key?: string | null;
  clear_secret?: boolean;
  max_results: number;
  safe_search: WebSearchSafeSearch;
  allowed_domains?: string[];
  blocked_domains?: string[];
}

export interface TestWebSearchConfigRequest {
  provider?: WebSearchProvider | null;
  endpoint?: string | null;
  api_key_env?: string | null;
  api_key?: string | null;
}

export interface WebSearchTestResult {
  ok: boolean;
  status: string;
  reason_code: string;
  message: string;
  provider: string;
  latency_ms: number;
}

export interface WebSearchTestResponse {
  schema_version: typeof WORKBENCH_SCHEMA_VERSION;
  result: WebSearchTestResult;
}
