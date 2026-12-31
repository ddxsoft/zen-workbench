import type { WORKBENCH_SCHEMA_VERSION } from './common.js';

export type ZenKbAuthMode = 'bearer_env' | 'bearer_secret' | 'none';
export type ZenKbRetrievalMode = 'hybrid' | 'vector' | 'keyword';

export interface ZenKbRetrievalConfig {
  mode: ZenKbRetrievalMode;
  top_k: number;
  score_threshold: number;
  timeout_ms: number;
  include_citations: boolean;
}

export interface ZenKbConfigView {
  enabled: boolean;
  base_url: string;
  auth_mode: ZenKbAuthMode;
  api_key_env?: string | null;
  has_secret: boolean;
  secret_hint?: string | null;
  default_kb_ids: string[];
  retrieval: ZenKbRetrievalConfig;
  expected_instance_id?: string | null;
}

export interface ZenKbConfigResponse {
  schema_version: typeof WORKBENCH_SCHEMA_VERSION;
  revision: number;
  config: ZenKbConfigView;
  hot_reloaded?: boolean;
}

export interface UpdateZenKbConfigRequest {
  expected_revision: number;
  enabled: boolean;
  base_url: string;
  auth_mode: ZenKbAuthMode;
  api_key_env?: string | null;
  api_key?: string | null;
  clear_secret?: boolean;
  default_kb_ids?: string[];
  retrieval: ZenKbRetrievalConfig;
  expected_instance_id?: string | null;
}

export interface TestZenKbConfigRequest {
  base_url?: string | null;
  auth_mode?: ZenKbAuthMode | null;
  api_key_env?: string | null;
  api_key?: string | null;
  timeout_ms?: number | null;
}

export interface ZenKbTestResult {
  ok: boolean;
  status: string;
  reason_code: string;
  message: string;
  service_version?: string | null;
  contract_version?: string | null;
  instance_id?: string | null;
  retrieval_ready: boolean;
  collection_count?: number | null;
  latency_ms: number;
}

export interface ZenKbTestResponse {
  schema_version: typeof WORKBENCH_SCHEMA_VERSION;
  result: ZenKbTestResult;
}

export interface ZenKbCollectionItem {
  id: string;
  title: string;
  state: string;
  updated_at: string;
}

export interface ZenKbCollectionsResponse {
  schema_version: typeof WORKBENCH_SCHEMA_VERSION;
  instance_id?: string | null;
  collections: ZenKbCollectionItem[];
}
