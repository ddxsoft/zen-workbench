import type { WORKBENCH_SCHEMA_VERSION } from './common.js';

export type McpMutationRiskClass = 'write_workspace' | 'write_external' | 'vcs_mutation';

export interface McpServerSnapshot {
  server_id: string;
  display_name: string;
  enabled: boolean;
  transport: string;
  read_only: boolean;
  runtime_state: string;
  reason_code?: string | null;
  /** One of ready, partial, missing, expired, stale_config_digest, blocked_edition, blocked_trust, not_applicable */
  grant_status?: string | null;
  active_mutation_grant_count?: number;
  mutation_risk_class?: McpMutationRiskClass | null;
  mutation_scope?: string | null;
  network_scope?: string | null;
  descriptor_hint_conflicts: string[];
  next_action?: string | null;
}

export interface McpServerListResponse {
  schema_version: typeof WORKBENCH_SCHEMA_VERSION;
  items: McpServerSnapshot[];
}

export interface McpToolGrantItem {
  normalized_tool_name: string;
  risk_class: string;
  workspace_scope?: string | null;
  network_scope?: string | null;
  approval_mode?: string | null;
  policy_revision?: string | null;
  expires_at?: string | null;
  config_digest?: string | null;
  is_active: boolean;
}

export interface McpGrantListResponse {
  schema_version: typeof WORKBENCH_SCHEMA_VERSION;
  server_id: string;
  items: McpToolGrantItem[];
}

export interface McpServerCheckSummary {
  checked_at: string;
  runtime_state: string;
  reason_code: string;
  startup_result: string;
  transport_error_category?: string | null;
  grant_status?: string | null;
  active_mutation_grant_count: number;
  mutation_scope?: string | null;
  descriptor_hint_conflicts: string[];
  tool_count: number;
  resource_count: number;
  message: string;
}

export interface McpServerCheckResponse {
  schema_version: typeof WORKBENCH_SCHEMA_VERSION;
  server: McpServerSnapshot;
  check: McpServerCheckSummary;
  grants: McpToolGrantItem[];
}

export interface McpRevokeServerGrantsResponse {
  schema_version: typeof WORKBENCH_SCHEMA_VERSION;
  server_id: string;
  revoked_count: number;
  server: McpServerSnapshot;
}

export interface McpRevokeToolGrantResponse {
  schema_version: typeof WORKBENCH_SCHEMA_VERSION;
  server_id: string;
  normalized_tool_name: string;
  revoked: true;
  server: McpServerSnapshot;
}

export type McpTransport = 'stdio' | 'http' | 'sse';
export type McpStartupPolicy = 'manual' | 'auto' | 'lazy';

export interface McpHeaderEnvBinding {
  name: 'Authorization' | 'X-API-Key';
  env_var: string;
  value_format: 'bearer' | 'raw';
}

export interface McpServerConfigView {
  server_id: string;
  display_name: string;
  enabled: boolean;
  transport: McpTransport;
  command?: string;
  args?: string[];
  working_dir?: string;
  env_vars?: string[];
  url?: string;
  header_envs?: McpHeaderEnvBinding[];
  allow_localhost?: boolean;
  allow_insecure_http?: boolean;
  network_scope?: string;
  startup_policy?: McpStartupPolicy;
  timeout_secs?: number;
  connect_timeout_secs?: number;
  request_timeout_secs?: number;
  tool_execution_timeout_secs?: number;
  max_response_bytes?: number;
  read_only: boolean;
  operator_attest_read_only?: boolean;
  allowed_tool_names?: string[];
  allowed_tool_name_prefixes?: string[];
  allowed_resource_uri_prefixes?: string[];
  allowed_mutation_tools?: string[];
  mutation_risk_class?: string;
  mutation_scope?: string;
  mutation_grant_ttl_secs?: number;
  mutation_max_input_bytes?: number;
  mutation_max_output_bytes?: number;
}

export interface McpServerConfigUpsertRequest {
  expected_revision: number;
  display_name?: string;
  enabled?: boolean;
  transport: McpTransport;
  command?: string;
  args?: string[];
  working_dir?: string;
  env_vars?: string[];
  url?: string;
  header_envs?: McpHeaderEnvBinding[];
  allow_localhost?: boolean;
  allow_insecure_http?: boolean;
  startup_policy?: McpStartupPolicy;
  timeout_secs?: number;
  connect_timeout_secs?: number;
  request_timeout_secs?: number;
  tool_execution_timeout_secs?: number;
  max_response_bytes?: number;
  read_only?: boolean;
  operator_attest_read_only?: boolean;
  allowed_tool_names?: string[];
  allowed_tool_name_prefixes?: string[];
  allowed_resource_uri_prefixes?: string[];
  allowed_mutation_tools?: string[];
  mutation_risk_class?: string;
  mutation_scope?: string;
  mutation_grant_ttl_secs?: number;
  mutation_max_input_bytes?: number;
  mutation_max_output_bytes?: number;
}

export interface McpServerConfigResponse {
  schema_version: typeof WORKBENCH_SCHEMA_VERSION;
  server_id: string;
  revision: number;
  config: McpServerConfigView;
  hot_reloaded?: boolean;
}

export interface McpServerConfigDeleteResponse {
  schema_version: typeof WORKBENCH_SCHEMA_VERSION;
  server_id: string;
  deleted: boolean;
  revoked_grant_count: number;
  hot_reloaded: boolean;
}
