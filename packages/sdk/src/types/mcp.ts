import type { WORKBENCH_SCHEMA_VERSION } from './common.js';

export interface McpServerSnapshot {
  server_id: string;
  display_name: string;
  enabled: boolean;
  transport: string;
  read_only: boolean;
  runtime_state: string;
  reason_code?: string | null;
  grant_status?: string | null;
  active_mutation_grant_count?: number;
  mutation_scope?: string | null;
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
