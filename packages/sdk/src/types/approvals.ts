import type { WORKBENCH_SCHEMA_VERSION } from './common.js';

export type ApprovalScopeValue = 'once' | 'session' | 'exact_rule';

export interface ApprovalCard {
  schema_version: typeof WORKBENCH_SCHEMA_VERSION;
  approval_request_id: string;
  task_id?: string;
  session_id: string;
  turn_id?: string | null;
  tool_call_id?: string | null;
  approval_state: string;
  requested_action?: string;
  reason?: string;
  resolution_note?: string | null;
  command?: string | null;
  path?: string | null;
  server_id?: string | null;
  raw_tool_name?: string | null;
  mutation_scope?: string | null;
  mcp_risk_class?: string | null;
  mcp_network_scope?: string | null;
  cwd_relative?: string | null;
  classification?: string | null;
  execpolicy_family?: string | null;
  execpolicy_digest?: string | null;
  allowed_scopes: ApprovalScopeValue[];
  requested_scope?: string | null;
  effective_scope?: string | null;
  risks: string[];
  policy_revision?: string | null;
  backend?: string | null;
  operator_explanation?: string | null;
  expires_at?: string | null;
  created_at?: string;
  updated_at: string;
  remembered_decision_state?: string | null;
}

export interface ApprovalListResponse {
  schema_version: typeof WORKBENCH_SCHEMA_VERSION;
  items: ApprovalCard[];
}

export interface RespondApprovalRequest {
  decision: 'approve' | 'deny';
  approval_scope?: ApprovalScopeValue | null;
  note?: string | null;
  expected_updated_at?: string | null;
  remember_for_profile?: boolean | null;
  session_id?: string | null;
  turn_id?: string | null;
  tool_call_id?: string | null;
  request_id?: string | null;
}

export interface RespondApprovalResponse {
  schema_version: typeof WORKBENCH_SCHEMA_VERSION;
  approval_request_id: string;
  approval_state: string;
  effective_scope?: string | null;
  task_id: string;
  task_lifecycle_state?: string | null;
  session_id: string;
  turn_id?: string | null;
  tool_call_id?: string | null;
  request_id?: string | null;
}

export interface RememberedApprovalItem {
  remembered_approval_id: string;
  profile_id: string;
  pattern_key: string;
  decision: string;
  note?: string | null;
  created_at: string;
}

export interface RememberedApprovalListResponse {
  schema_version: typeof WORKBENCH_SCHEMA_VERSION;
  items: RememberedApprovalItem[];
}

export type InteractionDecision =
  | { kind: 'choose_option'; option_id: string }
  | { kind: 'answer_text'; text: string }
  | { kind: 'approve_plan'; plan_id: string; plan_revision: number; digest: string }
  | { kind: 'return_plan'; plan_id: string; plan_revision: number; digest: string; feedback: string }
  | { kind: 'cancel_interaction' };

export interface ResolveInteractionRequest {
  revision: number;
  decision: InteractionDecision;
}

export interface PendingInteractionResponse {
  schema_version: typeof WORKBENCH_SCHEMA_VERSION;
  session_id?: string;
  interaction?: Record<string, unknown> | null;
  [key: string]: unknown;
}
