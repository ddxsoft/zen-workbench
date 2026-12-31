import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  WorkbenchApiError, WorkbenchClient,
  type EventStreamOptions, type WorkbenchRequestInit, type WorkbenchSseEvent,
} from '@zen-agent/workbench-sdk';
import { ZenCopilotPanel } from '../src/shell/ZenCopilotPanel.js';
import { useWorkbenchStore } from '../src/store/workbenchStore.js';

const initialCredentials = { baseUrl: '/proxy', bearerToken: 'host-managed' };
const resume = { sessionId: 'A', lastSequenceNo: 6 };
const completed: WorkbenchSseEvent = {
  schema_version: 'zen.workbench.events/v1', session_id: 'A', sequence_no: 7,
  event_type: 'AssistantTurnCompleted', payload: { turn_id: 't1' },
  recorded_at: '2026-12-28T00:00:00Z',
};

function setup() {
  const requests: string[] = [];
  const streams: (EventStreamOptions & { path: string })[] = [];
  const turns: unknown[] = [];
  const state = { cursor: 6, approval: false, workspace: 'local', missing: false,
    lifecycle: 'ACTIVE', created: undefined as unknown, busy: false };
  const client = new WorkbenchClient({
    kind: 'browser-same-origin', supportsCrossPortInstances: false,
    getCredentials: () => initialCredentials, setCredentials: () => {},
    async fetchJson<T>(path: string, init?: WorkbenchRequestInit): Promise<T> {
      const route = path.split('?')[0];
      requests.push((init?.method ?? 'GET') + ' ' + path);
      const session = { session_id: 'A', workspace_id: state.workspace, lifecycle_state: state.lifecycle };
      const card = {
        session_id: 'A', approval_request_id: 'apr', allowed_scopes: ['once', 'session'],
        updated_at: completed.recorded_at, risks: [], requested_action: 'native.program.run:anim:write',
      };
      if (route === '/capabilities') return { workspace_id: 'local', features: { provider_control: true } } as T;
      if (route === '/sessions') {
        state.created = init?.body;
        return (init?.method === 'POST' ? session : { items: [{ session_id: 'B' }] }) as T;
      }
      if (route === '/sessions/A' && state.missing) throw new WorkbenchApiError(404, 'workbench.not_found', 'missing', false);
      if (route === '/sessions/A') return session as T;
      if (route === '/sessions/A/interrupt') {
        state.lifecycle = 'INTERRUPTED';
        return {} as T;
      }
      if (route === '/sessions/A/transcript') {
        return { session_id: 'A', latest_sequence_no: state.cursor, items: [] } as T;
      }
      if (route === '/sessions/A/approvals') return { items: state.approval ? [card] : [] } as T;
      if (route === '/sessions/A/interaction') return { interaction: null } as T;
      if (route === '/programs/runs') return { items: [] } as T;
      if (route === '/sessions/A/turns') {
        if (state.busy) throw new WorkbenchApiError(409, 'workbench.session_busy', 'busy', true);
        turns.push(init?.body);
        return { turn_id: 't1' } as T;
      }
      throw new Error('Unexpected request ' + path);
    },
    async openEventStream(path, options) {
      streams.push({ path, ...options });
      options.onOpen?.();
      await new Promise<void>((resolve) => {
        options.signal.addEventListener('abort', () => resolve(), { once: true });
      });
    },
  });
  return { props: { client, initialCredentials, embedded: true }, requests, streams, turns, state };
}

afterEach(() => {
  cleanup();
  useWorkbenchStore.setState(useWorkbenchStore.getInitialState());
});

it('restores only the bound session, deduplicates callbacks and reopens the same session', async () => {
  const { props, streams, requests, turns } = setup();
  const onRuntimeEvent = vi.fn();
  const onTurnSettled = vi.fn();
  const options = { ...props, resume, onRuntimeEvent, onTurnSettled, className: 'host' };
  const panel = render(<ZenCopilotPanel {...options} />);
  await waitFor(() => expect(streams[0]?.lastEventId).toBe('6'));
  expect(streams[0]?.path).toBe('/sessions/A/events');
  const root = screen.getByTestId('zen-copilot-panel');
  expect(root.classList.contains('host')).toBe(true);
  expect(root.classList.contains('h-full')).toBe(true);
  expect(root.classList.contains('h-screen')).toBe(false);
  await act(async () => {
    streams[0]!.onEvent({ ...completed, session_id: 'B', sequence_no: 99 });
    streams[0]!.onEvent(completed);
    streams[0]!.onEvent(completed);
  });
  expect(onRuntimeEvent).toHaveBeenCalledTimes(1);
  expect(onTurnSettled).toHaveBeenCalledTimes(1);
  expect(onTurnSettled).toHaveBeenCalledWith({ sessionId: 'A', turnId: 't1' });
  const next = { ...options, resume: { sessionId: 'A', lastSequenceNo: 7 } };
  panel.rerender(<ZenCopilotPanel {...next} />);
  expect(streams).toHaveLength(1);
  panel.unmount();
  expect(streams[0]?.signal.aborted).toBe(true);
  render(<ZenCopilotPanel {...next} />);
  await waitFor(() => expect(streams[1]?.lastEventId).toBe('7'));
  act(() => streams[0]!.onEvent({ ...completed, sequence_no: 8 }));
  expect(onRuntimeEvent).toHaveBeenCalledTimes(1);
  expect(requests.join(' ')).not.toMatch(/GET \/sessions\?|\/sessions\/B|skills|provider|shell/);
  expect(turns).toHaveLength(0);
});

it('creates on first submit only and freezes the request before creating the session', async () => {
  const { props, requests, turns, state } = setup();
  const onSessionChange = vi.fn();
  const prepareTurn = (prompt: string) => {
    requests.push('prepare');
    return { prompt: 'snapshot ' + prompt, turn_id: 't1' };
  };
  render(<ZenCopilotPanel {...props} onSessionChange={onSessionChange} prepareTurn={prepareTurn} />);
  const input = await screen.findByRole('textbox');
  expect(requests).toEqual(['GET /capabilities']);
  expect(screen.queryByRole('combobox')).toBeNull();
  fireEvent.change(input, { target: { value: 'hello\nworld' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(turns).toEqual([{ prompt: 'snapshot hello\nworld', turn_id: 't1' }]));
  expect(state.created).toEqual({});
  expect(requests.slice(1, 3)).toEqual(['prepare', 'POST /sessions']);
  expect(onSessionChange).toHaveBeenCalledWith('A');
});

it('recovers an out-of-range cursor, updates approvals and reconnects without an unlock form', async () => {
  const { props, streams, state, turns, requests } = setup();
  const onCursorReset = vi.fn();
  const onRuntimeEvent = vi.fn();
  render(<ZenCopilotPanel {...props} resume={resume} canSubmit={false}
    onCursorReset={onCursorReset} onRuntimeEvent={onRuntimeEvent} />);
  await waitFor(() => expect(streams).toHaveLength(1));
  state.cursor = 2;
  await act(async () => streams[0]!.onEvent({
    ...completed, sequence_no: 0, event_type: 'WatchCursorOutOfRange', payload: {},
  }));
  expect(streams[0]?.signal.aborted).toBe(true);
  expect(streams[1]?.lastEventId).toBe('2');
  expect(onCursorReset).toHaveBeenCalledWith('A', 2);
  expect(onRuntimeEvent).not.toHaveBeenCalled();
  state.approval = true;
  await act(async () => streams[1]!.onEvent({ ...completed, sequence_no: 3, event_type: 'ApprovalRequired' }));
  expect(screen.getByText('Approve (once)').closest('button')?.disabled).toBe(true);
  expect(screen.queryByText('Approve (session)')).toBeNull();
  expect(screen.getByText('Send').closest('button')?.disabled).toBe(true);
  expect.soft(screen.queryByText('Interrupt')).toBeNull();
  const reads = requests.length;
  await act(async () => streams[1]!.onEvent({
    ...completed, sequence_no: 4, event_type: 'TaskStateChanged', payload: { to_state: 'EXECUTING' },
  }));
  expect(requests).toHaveLength(reads);
  act(() => streams[1]!.onError(new WorkbenchApiError(401, 'unauthenticated', 'Expired', false)));
  expect(screen.queryByLabelText(/Bootstrap Token/)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }));
  await waitFor(() => expect(streams[2]?.lastEventId).toBe('4'));
  expect(turns).toHaveLength(0);
});

it('rejects a session from a different workspace before loading its history', async () => {
  const { props, state, requests, streams } = setup();
  state.workspace = 'other';
  render(<ZenCopilotPanel {...props} resume={resume} />);
  await screen.findByRole('alert');
  expect(requests).toEqual(['GET /capabilities', 'GET /sessions/A']);
  expect(streams).toHaveLength(0);
  expect(screen.queryByRole('textbox')).toBeNull();
});

it('keeps the draft when offline and rechecks the session before enabling actions', async () => {
  const { props, streams, state, turns } = setup();
  render(<ZenCopilotPanel {...props} resume={resume} canApprove={card => card.requested_action?.endsWith(':read') === true} />);
  await waitFor(() => expect(streams).toHaveLength(1));
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'draft' } });
  act(() => streams[0]!.onError(new WorkbenchApiError(503, 'workbench.unavailable', 'offline', true)));
  expect(useWorkbenchStore.getState().connected).toBe(false);
  expect(screen.getByText('Send').closest('button')?.disabled).toBe(true);
  state.approval = true;
  await act(async () => streams[0]!.onOpen?.());
  expect(useWorkbenchStore.getState().connected).toBe(true);
  expect(screen.getByDisplayValue('draft')).toBeTruthy();
  expect(screen.getByText('Approve (once)').closest('button')?.disabled).toBe(true);
  expect(screen.getByText('Send').closest('button')?.disabled).toBe(true);
  expect(turns).toHaveLength(0);
});

it.each(['missing', 'interrupted'])('only detaches a %s session on user action', async reason => {
  const { props, streams, requests, state, turns } = setup();
  const onSessionChange = vi.fn();
  state.missing = reason === 'missing';
  render(<ZenCopilotPanel {...props} resume={resume} onSessionChange={onSessionChange} />);
  if (!state.missing) {
    await waitFor(() => expect(streams).toHaveLength(1));
    fireEvent.click(screen.getByText('Interrupt'));
  }
  const reset = await screen.findByRole('button', { name: '解除绑定并开始新会话' });
  expect(onSessionChange).not.toHaveBeenCalled();
  fireEvent.click(reset);
  expect(onSessionChange).toHaveBeenCalledWith(null);
  expect(useWorkbenchStore.getState().activeSessionId).toBeNull();
  expect(requests).not.toContain('POST /sessions');
  expect(turns).toHaveLength(0);
  expect((await screen.findByRole('textbox') as HTMLTextAreaElement).disabled).toBe(false);
});

it('ignores older same-session snapshots including empty approvals', async () => {
  const { props, streams, state } = setup();
  render(<ZenCopilotPanel {...props} resume={resume} />);
  await waitFor(() => expect(streams).toHaveLength(1));
  const get = useWorkbenchStore.getState;
  const client = props.client;
  let release!: () => void;
  const old = client.listSessionApprovals('A', 'pending');
  const delayed = new Promise<void>(resolve => { release = resolve; });
  const spy = vi.spyOn(client, 'listSessionApprovals').mockImplementationOnce(() => delayed.then(() => old));
  const earlier = get().refreshActiveSession();
  await waitFor(() => expect(spy).toHaveBeenCalled());
  state.approval = true;
  await act(async () => streams[0]!.onEvent({ ...completed, event_type: 'ApprovalRequired' }));
  await act(async () => { release(); await earlier; });
  expect(get().pendingApprovals).toHaveLength(1);
  expect(get().streamState.lastSequenceNo).toBe(7);
});

it('notifies the host of admission only after a successful turn and keeps rejected input', async () => {
  const { props, streams, state } = setup();
  const onTurnAccepted = vi.fn();
  const onTurnRejected = vi.fn();
  render(<ZenCopilotPanel {...props} resume={resume} prepareTurn={prompt => ({ prompt, turn_id: 't1' })}
    onTurnAccepted={onTurnAccepted} onTurnRejected={onTurnRejected} />);
  await waitFor(() => expect(streams).toHaveLength(1));
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'second' } });
  state.busy = true;
  fireEvent.click(screen.getByText('Send'));
  await waitFor(() => expect(onTurnRejected).toHaveBeenCalledWith('t1'));
  expect(onTurnAccepted).not.toHaveBeenCalled();
  expect(screen.getByDisplayValue('second')).toBeTruthy();
  state.busy = false;
  fireEvent.click(screen.getByText('Send'));
  await waitFor(() => expect(onTurnAccepted).toHaveBeenCalledWith('t1'));
});

it('keeps the admission callback when the same session resets its cursor during a POST', async () => {
  const { props, streams } = setup();
  let accept!: () => void;
  const response = new Promise<void>(resolve => { accept = resolve; });
  const submit = vi.spyOn(props.client, 'submitTurn').mockImplementation(async () => {
    await response;
    return { session_id: 'A', turn_id: 't1', status: 'accepted', events_url: '/events', schema_version: 'zen.workbench/v1' };
  });
  const onTurnAccepted = vi.fn();
  const onTurnRejected = vi.fn();
  render(<ZenCopilotPanel {...props} resume={resume} prepareTurn={prompt => ({ prompt, turn_id: 't1' })}
    onTurnAccepted={onTurnAccepted} onTurnRejected={onTurnRejected} />);
  await waitFor(() => expect(streams).toHaveLength(1));
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'continue' } });
  fireEvent.click(screen.getByText('Send'));
  await waitFor(() => expect(submit).toHaveBeenCalledOnce());
  await act(async () => streams[0]!.onEvent({
    ...completed, sequence_no: 0, event_type: 'WatchCursorOutOfRange', payload: {},
  }));
  await waitFor(() => expect(streams).toHaveLength(2));
  await act(async () => { accept(); });
  expect(onTurnAccepted).toHaveBeenCalledWith('t1');
  expect(onTurnRejected).not.toHaveBeenCalled();
});

it('does not let a pre-failure EXECUTING snapshot lock sending after a denied tool', async () => {
  const { props, streams } = setup();
  render(<ZenCopilotPanel {...props} resume={resume} />);
  await waitFor(() => expect(streams).toHaveLength(1));
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'next' } });
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const session = (await props.client.getSession('A'));
  vi.spyOn(props.client, 'getSession')
    .mockImplementationOnce(async () => {
      await gate;
      return { ...session, latest_task_lifecycle_state: 'EXECUTING' };
    })
    .mockResolvedValue({ ...session, latest_task_lifecycle_state: 'FAILED' });
  const slow = useWorkbenchStore.getState().refreshActiveSession();
  await act(async () => {
    streams[0]!.onEvent({ ...completed, event_type: 'TaskStateChanged', payload: { from_state: 'EXECUTING', to_state: 'FAILED' } });
    streams[0]!.onEvent({ ...completed, sequence_no: 8, event_type: 'AssistantTurnFailed' });
    release();
    await slow;
  });
  expect(screen.getByText('Send').closest('button')?.disabled).toBe(false);
});
