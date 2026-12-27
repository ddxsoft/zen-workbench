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
