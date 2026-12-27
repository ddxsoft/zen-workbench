import { describe, expect, it } from 'vitest';
import {
  STOP_DIRECTIVE_CATEGORIES,
  connectSessionEventStream,
  createInitialSessionStreamState,
  parseSseStream,
  reduceWorkbenchEvent,
} from '../src/sse/index.js';
import { WorkbenchApiError, type WorkbenchTransport } from '../src/transport/types.js';
import type { StopDirectiveCategory, WorkbenchSseEvent } from '../src/types/events.js';

describe('parseSseStream', () => {
  it('parses chunked multi-line SSE frames across arbitrary UTF-8 byte splits', async () => {
    const encoder = new TextEncoder();
    const raw =
      'id: 1\n' +
      'event: TurnDelta\n' +
      'data: {"schema_version":"zen.workbench.events/v1","session_id":"s1",\n' +
      'data: "sequence_no":1,"event_type":"TurnDelta","payload":{"text":"你好世界"},"recorded_at":"2026-12-27T00:00:00Z"}\n\n' +
      'id: 2\n' +
      'event: TurnCompleted\n' +
      'data: {"schema_version":"zen.workbench.events/v1","session_id":"s1","sequence_no":2,"event_type":"TurnCompleted","payload":{},"recorded_at":"2026-12-27T00:00:01Z"}\n\n';
    const bytes = encoder.encode(raw);

    // Split into tiny 5-byte chunks (splitting multi-byte UTF-8 characters mid-codepoint)
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let i = 0; i < bytes.length; i += 5) {
          controller.enqueue(bytes.slice(i, i + 5));
        }
        controller.close();
      },
    });

    const received: WorkbenchSseEvent[] = [];
    await parseSseStream(stream, (ev) => received.push(ev));

    expect(received).toHaveLength(2);
    expect(received[0]?.sequence_no).toBe(1);
    expect((received[0]?.payload as { text?: string }).text).toBe('你好世界');
    expect(received[1]?.sequence_no).toBe(2);
    expect(received[1]?.event_type).toBe('TurnCompleted');
  });
});

describe('reduceWorkbenchEvent', () => {
  it('deduplicates by sequence_no, projects all 6 canonical stop_directive categories, and projects wakeup_disposition', () => {
    expect(STOP_DIRECTIVE_CATEGORIES).toEqual([
      'outcome_unknown',
      'approval_required',
      'version_conflict',
      'write_ambiguous',
      'unresolved_operation',
      'blocker_stop',
    ]);

    let state = createInitialSessionStreamState();

    STOP_DIRECTIVE_CATEGORIES.forEach((category: StopDirectiveCategory, idx: number) => {
      const seq = idx + 1;
      const ev: WorkbenchSseEvent = {
        schema_version: 'zen.workbench.events/v1',
        session_id: 's1',
        sequence_no: seq,
        event_type: 'ToolCallCompleted',
        recorded_at: '2026-12-27T00:00:00Z',
        payload: {
          run_id: `run-${seq}`,
          stop_directive: {
            category,
            reason: `reason-${category}`,
            allowed_next_action: `action-${category}`,
            recovery_of: seq === 6 ? 'run-prev' : null,
          },
        },
      };
      state = reduceWorkbenchEvent(state, ev);
      expect(state.lastSequenceNo).toBe(seq);
      expect(state.activeStopDirective?.category).toBe(category);
      expect(state.activeStopDirective?.reason).toBe(`reason-${category}`);
      expect(state.activeStopDirective?.allowed_next_action).toBe(`action-${category}`);
    });

    // Duplicate sequence_no is ignored
    const prevCount = state.events.length;
    state = reduceWorkbenchEvent(state, {
      schema_version: 'zen.workbench.events/v1',
      session_id: 's1',
      sequence_no: 3,
      event_type: 'ToolCallCompleted',
      recorded_at: '2026-12-27T00:00:00Z',
      payload: {},
    });
    expect(state.events.length).toBe(prevCount);

    // Wakeup disposition from program.run.finished & shell.run.finished
    state = reduceWorkbenchEvent(state, {
      schema_version: 'zen.workbench.events/v1',
      session_id: 's1',
      sequence_no: 7,
      event_type: 'program.run.finished',
      recorded_at: '2026-12-27T00:00:02Z',
      payload: {
        run_id: 'prog-1',
        wakeup_disposition: 'auto_resumed',
      },
    });
    expect(state.wakeupByHandle['prog-1']).toBe('auto_resumed');

    state = reduceWorkbenchEvent(state, {
      schema_version: 'zen.workbench.events/v1',
      session_id: 's1',
      sequence_no: 8,
      event_type: 'shell.run.finished',
      recorded_at: '2026-12-27T00:00:03Z',
      payload: {
        handle_id: 'sh-9',
        wakeup_disposition: 'notified',
      },
    });
    expect(state.wakeupByHandle['sh-9']).toBe('notified');
  });

  it('reads a nested tool stop even when the projection is not valid JSON', () => {
    const directive = {
      category: 'version_conflict', reason: 'stale version', allowed_next_action: 'reload',
    };
    const state = reduceWorkbenchEvent(createInitialSessionStreamState(), {
      schema_version: 'zen.workbench.events/v1',
      session_id: 's1', sequence_no: 1, event_type: 'ToolCallCompleted',
      recorded_at: '2026-12-28T00:00:00Z',
      payload: {
        tool_call_id: 'call1', output_projection_json: 'truncated',
        output_json: JSON.stringify({ stop_directive: directive }),
      },
    });
    expect(state.activeStopDirective).toMatchObject(directive);
    expect(state.stopDirectiveByRunId.call1).toEqual(state.activeStopDirective);

    const malformed = reduceWorkbenchEvent(state, {
      ...state.events[0]!, sequence_no: 2,
      payload: { output_json: '{"stop_directive":{"category":"outcome_unknown"}}' },
    });
    expect(malformed.activeStopDirective).toEqual(state.activeStopDirective);
  });

  it('connectSessionEventStream forwards Last-Event-ID on reconnect and stops on 401', async () => {
    const seenLastIds: Array<string | undefined> = [];
    const statuses: string[] = [];
    let attempt = 0;

    const transport: WorkbenchTransport = {
      kind: 'browser-same-origin',
      supportsCrossPortInstances: false,
      getCredentials: () => ({ baseUrl: '/api/workbench/v1', bearerToken: 'a'.repeat(64) }),
      setCredentials: () => {},
      fetchJson: async () => {
        throw new Error('unused');
      },
      async openEventStream(_path, opts) {
        seenLastIds.push(opts.lastEventId);
        attempt += 1;
        if (attempt === 1) {
          opts.onOpen?.();
          opts.onEvent({
            schema_version: 'zen.workbench.events/v1',
            session_id: 's1',
            sequence_no: 4,
            event_type: 'TurnDelta',
            payload: { text: 'hi' },
            recorded_at: '2026-12-27T00:00:00Z',
          });
          opts.onEvent({
            schema_version: 'zen.workbench.events/v1',
            session_id: 'other', sequence_no: 99, event_type: 'AssistantTurnCompleted',
            payload: {}, recorded_at: '2026-12-28T00:00:00Z',
          });
          opts.onError(new WorkbenchApiError(503, 'workbench.unavailable', 'transient', true));
          return;
        }
        opts.onError(new WorkbenchApiError(401, 'workbench.unauthenticated', 'expired', false));
      },
    };

    const controller = new AbortController();
    await connectSessionEventStream({
      transport,
      sessionId: 's1',
      signal: controller.signal,
      onEvent: () => {},
      onStatusChange: (s) => statuses.push(s),
    });

    expect(seenLastIds).toEqual([undefined, '4']);
    expect(statuses).toContain('connected');
    expect(statuses[statuses.length - 1]).toBe('closed');
  });
});
