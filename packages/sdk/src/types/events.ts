import type { WORKBENCH_EVENTS_SCHEMA_VERSION } from './common.js';

export const STOP_DIRECTIVE_CATEGORIES = [
  'outcome_unknown',
  'approval_required',
  'version_conflict',
  'write_ambiguous',
  'unresolved_operation',
  'blocker_stop',
] as const;

export type StopDirectiveCategory = (typeof STOP_DIRECTIVE_CATEGORIES)[number];

export interface StopDirective {
  category: StopDirectiveCategory;
  reason: string;
  allowed_next_action: string;
  recovery_of?: string | null;
}

export type WakeupDisposition = 'notified' | 'auto_resumed' | 'suppressed';

export interface WorkbenchSseEvent {
  schema_version: typeof WORKBENCH_EVENTS_SCHEMA_VERSION;
  session_id: string;
  sequence_no: number;
  event_type: string;
  payload: Record<string, unknown>;
  recorded_at: string;
}
