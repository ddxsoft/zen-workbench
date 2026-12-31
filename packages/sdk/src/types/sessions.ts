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
