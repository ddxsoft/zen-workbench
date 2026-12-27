import type { WORKBENCH_SCHEMA_VERSION } from './common.js';

export interface ShellProgressLine {
  stream: string;
  elapsed_ms: number;
  line: string;
}

export interface ShellHandleSummary {
  handle_id: string;
  command_preview: string;
  cwd_relative?: string | null;
  status: string;
  exit_code?: number | null;
  elapsed_ms: number;
  completed: boolean;
  progress_tail: ShellProgressLine[];
  artifact_id?: string | null;
  content_trust: string;
}

export interface ShellRunListResponse {
  schema_version: typeof WORKBENCH_SCHEMA_VERSION;
  session_id: string;
  active: ShellHandleSummary[];
  recent_completed: ShellHandleSummary[];
}

export interface ProgramRunSummary {
  run_id: string;
  workspace_id: string;
  session_id: string;
  task_id?: string | null;
  program_id: string;
  registry_digest: string;
  subcommand: string;
  classification: string;
  argv_digest: string;
  intent_id?: string | null;
  recovery_of?: string | null;
  state: string;
  outcome?: string | null;
  exit_code?: number | null;
  elapsed_ms?: number | null;
  handle_id?: string | null;
  artifact_refs?: unknown;
  started_at?: string;
  finished_at?: string | null;
}

export interface ProgramRunListResponse {
  schema_version: typeof WORKBENCH_SCHEMA_VERSION;
  items: ProgramRunSummary[];
}

export interface OutputArtifactReadParams {
  stream?: 'stdout' | 'stderr';
  offset_bytes?: number;
  limit_bytes?: number;
  grep_pattern?: string;
}

export interface OutputArtifactResponse {
  schema_version: typeof WORKBENCH_SCHEMA_VERSION;
  artifact_id: string;
  stream: string;
  offset_bytes: number;
  next_offset_bytes: number;
  total_bytes: number;
  eof: boolean;
  content: string;
  content_trust: string;
  [key: string]: unknown;
}

export interface OpsMetricsQuery {
  workspace_id?: string;
  session_id?: string;
  intent_id?: string;
  since?: string;
  until?: string;
}

export interface OpsMetricsResponse {
  schema_version: string;
  [key: string]: unknown;
}
