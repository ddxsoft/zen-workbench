import {
  STOP_DIRECTIVE_CATEGORIES,
  type StopDirective,
  type StopDirectiveCategory,
  type WakeupDisposition,
  type WorkbenchSseEvent,
} from '../types/events.js';
import type { WorkbenchApiError, WorkbenchTransport } from '../transport/types.js';

export { STOP_DIRECTIVE_CATEGORIES };

const CATEGORY_SET = new Set<string>(STOP_DIRECTIVE_CATEGORIES);
const WAKEUP_SET = new Set<WakeupDisposition>(['notified', 'auto_resumed', 'suppressed']);

export interface SessionStreamState {
  lastSequenceNo: number;
  events: WorkbenchSseEvent[];
  activeStopDirective: StopDirective | null;
  stopDirectiveByRunId: Record<string, StopDirective>;
  wakeupByHandle: Record<string, WakeupDisposition>;
  cursorOutOfRange: boolean;
}

export function createInitialSessionStreamState(): SessionStreamState {
  return {
    lastSequenceNo: 0,
    events: [],
    activeStopDirective: null,
    stopDirectiveByRunId: {},
    wakeupByHandle: {},
    cursorOutOfRange: false,
  };
}

export function normalizeStopDirective(raw: unknown): StopDirective | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.category !== 'string' || !CATEGORY_SET.has(obj.category)) {
    return null;
  }
  if (typeof obj.reason !== 'string' || typeof obj.allowed_next_action !== 'string' ||
      (obj.recovery_of != null && typeof obj.recovery_of !== 'string')) return null;
  return {
    category: obj.category as StopDirectiveCategory,
    reason: obj.reason,
    allowed_next_action: obj.allowed_next_action,
    recovery_of: obj.recovery_of ?? null,
  };
}

function toolStopDirective(raw: unknown): StopDirective | null {
  if (typeof raw !== 'string') return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (value && typeof value === 'object' && 'stop_directive' in value) {
      return normalizeStopDirective(value.stop_directive);
    }
  } catch {
    // Tool output may be plain text or a truncated projection.
  }
  return null;
}

export function reduceWorkbenchEvent(
  state: SessionStreamState,
  event: WorkbenchSseEvent
): SessionStreamState {
  if (event.event_type === 'WatchCursorOutOfRange') {
    return { ...state, cursorOutOfRange: true };
  }
  if (event.sequence_no > 0 && event.sequence_no <= state.lastSequenceNo) {
    return state;
  }

  const nextLastSeq = Math.max(state.lastSequenceNo, event.sequence_no);
  const nextEvents = [...state.events, event];
  let activeStopDirective = state.activeStopDirective;
  let stopDirectiveByRunId = state.stopDirectiveByRunId;
  let wakeupByHandle = state.wakeupByHandle;

  const payload = event.payload ?? {};
  const maybeDirective = normalizeStopDirective(payload.stop_directive) ??
    (event.event_type === 'ToolCallCompleted'
      ? toolStopDirective(payload.output_projection_json) ?? toolStopDirective(payload.output_json)
      : null);
  if (maybeDirective) {
    activeStopDirective = maybeDirective;
    const runId =
      typeof payload.run_id === 'string'
        ? payload.run_id
        : typeof payload.tool_call_id === 'string'
          ? payload.tool_call_id
          : null;
    if (runId) {
      stopDirectiveByRunId = { ...stopDirectiveByRunId, [runId]: maybeDirective };
    }
  }

  if (
    (event.event_type === 'program.run.finished' || event.event_type === 'shell.run.finished') &&
    typeof payload.wakeup_disposition === 'string' &&
    WAKEUP_SET.has(payload.wakeup_disposition as WakeupDisposition)
  ) {
    const key =
      typeof payload.handle_id === 'string'
        ? payload.handle_id
        : typeof payload.run_id === 'string'
          ? payload.run_id
          : null;
    if (key) {
      wakeupByHandle = {
        ...wakeupByHandle,
        [key]: payload.wakeup_disposition as WakeupDisposition,
      };
    }
  }

  return {
    lastSequenceNo: nextLastSeq,
    events: nextEvents,
    activeStopDirective,
    stopDirectiveByRunId,
    wakeupByHandle,
    cursorOutOfRange: state.cursorOutOfRange,
  };
}

export interface ReconnectingStreamOptions {
  transport: WorkbenchTransport;
  sessionId: string;
  initialSequenceNo?: number;
  signal: AbortSignal;
  onEvent: (event: WorkbenchSseEvent) => void;
  onError?: (error: WorkbenchApiError) => void;
  onStatusChange?: (status: 'connecting' | 'connected' | 'reconnecting' | 'closed') => void;
}

export async function connectSessionEventStream(
  options: ReconnectingStreamOptions
): Promise<void> {
  let lastSeq = options.initialSequenceNo ?? 0;
  let attempt = 0;

  while (!options.signal.aborted) {
    options.onStatusChange?.(attempt === 0 ? 'connecting' : 'reconnecting');
    let fatalError = false;
    let hadError = false;

    await options.transport.openEventStream(
      `/sessions/${encodeURIComponent(options.sessionId)}/events`,
      {
        lastEventId: lastSeq > 0 ? String(lastSeq) : undefined,
        signal: options.signal,
        onOpen: () => {
          attempt = 0;
          options.onStatusChange?.('connected');
        },
        onEvent: (event) => {
          // A late frame must not advance the cursor used on reconnect.
          if (options.signal.aborted || event.session_id !== options.sessionId) return;
          attempt = 0;
          options.onStatusChange?.('connected');
          if (event.sequence_no > lastSeq) {
            lastSeq = event.sequence_no;
          }
          options.onEvent(event);
        },
        onError: (err) => {
          hadError = true;
          options.onError?.(err);
          if (err.status === 401 || err.status === 403 || err.status === 404) {
            fatalError = true;
          }
        },
      }
    );

    if (options.signal.aborted || fatalError) {
      break;
    }
    attempt += 1;
    const delayMs = hadError ? Math.min(10_000, 500 * 2 ** Math.min(attempt - 1, 5)) : 1000;
    await new Promise<void>((resolve) => {
      const onAbort = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        options.signal.removeEventListener('abort', onAbort);
        resolve();
      }, delayMs);
      options.signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  options.onStatusChange?.('closed');
}
