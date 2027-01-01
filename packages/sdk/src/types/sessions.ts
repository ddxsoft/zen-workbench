import type { WORKBENCH_SCHEMA_VERSION } from './common.js';

export interface CreateSessionRequest {
  title?: string | null;
  workspace_id?: string | null;
}

export interface SessionListItem {
  session_id: string;
  title?: string | null;
  workspace_id?: string;
  lifecycle_state?: string;
  active_stage?: string | null;
  plan_mode?: boolean;
  runtime_event_count?: number;
  last_event_type?: string | null;
  latest_task_lifecycle_state?: string | null;
  latest_approval_request_id?: string | null;
  latest_approval_request_state?: string | null;
}

export interface SessionSummary extends SessionListItem {
  schema_version: typeof WORKBENCH_SCHEMA_VERSION;
  latest_task_id?: string | null;
}

export type ContextSource =
  | 'protocol' | 'unattributed' | 'system' | 'tool_schema' | 'profile' | 'skill'
  | 'memory' | 'knowledge' | 'session_projection' | 'replay' | 'current_user' | 'active_tool_chain';

export type ContextDropReason =
  | 'low_priority_trimmed' | 'section_cap_exceeded' | 'skill.required_context_exceeds_budget'
  | 'reactive_compaction' | 'history_removed' | 'explicit_unit_cap' | 'explicit_byte_cap'
  | 'budget_exhausted' | 'lower_priority' | 'lower_relevance' | 'minimum_allocation_unsatisfied'
  | 'critical_input_exceeds_budget' | 'provider_window_missing_fallback';

export interface SessionContext {
  state: 'available' | 'partial' | 'unavailable';
  estimated_input_units: number | null;
  actual_input_tokens: number | null;
  hard_input_limit_units: number | null;
  source_units: Partial<Record<ContextSource, number>> | null;
  drop_reasons: { reason: ContextDropReason; count: number }[];
  saved_units: number | null;
  constraint_coverage: { verified: number; required: number } | null;
}

export interface SessionListResponse {
  schema_version: typeof WORKBENCH_SCHEMA_VERSION;
  items: SessionListItem[];
}

export interface TranscriptItem {
  sequence_no?: number;
  role?: string;
  text?: string;
  content?: string;
  source_event_type?: string;
  recorded_at?: string;
  turn_id?: string | null;
  created_at?: string;
  [key: string]: unknown;
}

export interface TranscriptResponse {
  schema_version: typeof WORKBENCH_SCHEMA_VERSION;
  session_id: string;
  runtime_event_count: number;
  latest_sequence_no: number;
  last_event_type?: string | null;
  items: TranscriptItem[];
}

export interface SubmitTurnRequest {
  prompt: string;
  turn_id?: string | null;
  skill_names?: string[];
  interaction_capabilities?: string[];
  subagent_preset?: string | null;
}

export interface SubmitTurnResponse {
  schema_version: typeof WORKBENCH_SCHEMA_VERSION;
  session_id: string;
  turn_id: string;
  status: string;
  events_url: string;
}

export interface CancelTurnRequest {
  reason?: string | null;
}

export interface PlanModeRequest {
  enabled: boolean;
}
