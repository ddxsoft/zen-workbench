import { afterEach, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  WorkbenchClient,
  type EventStreamOptions, type SubmitTurnRequest, type WorkbenchRequestInit,
} from '@zen-agent/workbench-sdk';
import { ChatTimeline } from '../src/features/chat/ChatTimeline.js';
import { TurnComposer } from '../src/features/chat/TurnComposer.js';
import { useWorkbenchStore } from '../src/store/workbenchStore.js';

const question = '有哪些能用的技能';
const byName = (name: string) => screen.queryByRole('button', { name });

afterEach(() => {
  useWorkbenchStore.getState().stopEventStream();
  cleanup();
  useWorkbenchStore.setState(useWorkbenchStore.getInitialState());
});

async function setup({
  interrupted = false, early = false, stale = false, restored = false, partial = false,
  restoredPrompt = question, running = false, externalBeforeSnapshot = false,
  streamSubmission = false, externalText = 'external prompt',
} = {}) {
  const streams: EventStreamOptions[] = [];
  const turns: { session: string; body: SubmitTurnRequest }[] = [];
  const createdTitles: string[] = [];
  let external = false;
  let unavailableTranscript = false;
  let seq = 10;
  let promptSequence = 9;
  let previousPrompt = 0;
  let latest = running ? 'EXECUTING' : interrupted || restored ? 'FAILED' : 'COMPLETED';
  let lastPrompt = interrupted || restored ? restoredPrompt : '';
  const taskId = () => external ? 'other-task' : 'task' + turns.length;
  const session = (id: string) => ({
    session_id: id, runtime_event_count: seq,
    lifecycle_state: id === 'A' && interrupted ? 'INTERRUPTED' : 'ACTIVE',
    latest_task_id: taskId(),
    latest_task_lifecycle_state: stale && latest === 'FAILED' ? 'EXECUTING' :
      id === 'A' || turns.at(-1)?.session === id ? latest : null,
  });
  function emit(type: string, payload: Record<string, unknown>, index = 0) {
    streams[index]!.onEvent({
      schema_version: 'zen.workbench.events/v1', event_type: type, payload,
      session_id: index === 0 ? 'A' : 'B', sequence_no: ++seq,
      recorded_at: '2026-12-31T08:28:26Z',
    });
  }
  function finish(type: string, turnId = 't1') {
    latest = type === 'TurnCancelled' ? 'CANCELED' : type === 'AssistantTurnCompleted' ? 'COMPLETED' : 'FAILED';
    emit(type, {
      turn_id: turnId, task_id: taskId(), display_message: '模型调用失败',
      message: 'private provider detail',
    });
    emit('TaskStateChanged', { task_id: taskId(), to_state: latest });
  }
  const client = new WorkbenchClient({
    kind: 'browser-same-origin', supportsCrossPortInstances: false,
    getCredentials: () => ({ baseUrl: '/proxy', bearerToken: 'local-test' }),
    setCredentials: () => {},
    async fetchJson<T>(path: string, init?: WorkbenchRequestInit): Promise<T> {
      const route = path.split('?')[0]!;
      if (route === '/sessions') {
        if (init?.method === 'POST') createdTitles.push((init.body as { title: string }).title);
        return (init?.method === 'POST' ? session('B') : { items: [session('A'), session('B')] }) as T;
      }
      if (route === '/capabilities') return { features: {} } as T;
      if (route === '/skills/catalog') return { items: [{ skill_name: 'skill.safe-execution' }] } as T;
      const id = route.split('/')[2]!;
      if (route === '/sessions/' + id) return session(id) as T;
      if (route.endsWith('/interrupt')) {
        interrupted = true;
        return {} as T;
      }
      if (route.endsWith('/transcript')) {
        if (unavailableTranscript) throw new Error('Transcript temporarily unavailable');
        const items: Record<string, unknown>[] = lastPrompt && (id === 'A' || turns.at(-1)?.session === id)
          ? [{ role: 'user', text: lastPrompt, sequence_no: promptSequence }] : [];
        if (external && previousPrompt && turns.length) {
          items.unshift({ role: 'user', text: turns.at(-1)?.body.prompt, sequence_no: previousPrompt });
        }
        if (partial && id === 'A' && latest === 'FAILED') {
          items.push({ role: 'tool', text: 'tool output' },
            { role: 'assistant', source_event_type: 'AssistantTurnInterrupted', text: 'saved partial' });
        }
        return { session_id: id, latest_sequence_no: seq, items } as T;
      }
      if (route.endsWith('/interaction')) return { interaction: null } as T;
      if (route.endsWith('/turns')) {
        external = false;
        unavailableTranscript = false;
        const body = init?.body as SubmitTurnRequest;
        turns.push({ session: id, body });
        lastPrompt = body.prompt;
        latest = 'EXECUTING';
        const turn_id = body.turn_id ?? 't' + turns.length;
        if (streamSubmission) emit('UserPromptSubmitted', { turn_id, prompt_text: body.prompt });
        else seq++;
        promptSequence = seq;
        if (early && turns.length === 1) finish('AssistantTurnFailed', turn_id);
        if (externalBeforeSnapshot && turns.length === 1) finishExternalTurn();
        return { session_id: id, turn_id, status: 'accepted' } as T;
      }
      return { items: [] } as T;
    },
    async openEventStream(_path, options) {
      streams.push(options);
      options.onOpen?.();
      await new Promise<void>((resolve) => {
        options.signal.addEventListener('abort', () => resolve(), { once: true });
      });
    },
  });
  useWorkbenchStore.setState({ client, connected: true });
  await useWorkbenchStore.getState().refreshCore();
  await waitFor(() => expect(streams).toHaveLength(1));
  render(<><ChatTimeline /><TurnComposer /></>);
  const input = screen.getByRole('textbox') as HTMLTextAreaElement;
  async function submit() {
    fireEvent.change(input, { target: { value: question } });
    await act(async () => { fireEvent.click(byName('Send')!); });
    expect(turns).toHaveLength(1);
  }
  function externalStart(offline = false) {
    external = true;
    unavailableTranscript = offline;
    latest = 'EXECUTING';
    lastPrompt = externalText;
    emit('UserPromptSubmitted', { turn_id: 'external', prompt_text: lastPrompt });
    promptSequence = seq;
    emit('TaskStateChanged', { task_id: taskId(), to_state: latest });
  }
  function finishExternalTurn() {
    // Another client finished a turn while the event stream was disconnected.
    external = true;
    lastPrompt = externalText;
    latest = 'FAILED';
    previousPrompt = promptSequence;
    promptSequence = seq + 1;
    seq += 3;
  }
  async function externalSnapshot(state = 'FAILED') {
    finishExternalTurn();
    latest = state;
    await useWorkbenchStore.getState().refreshActiveSession();
  }
  return { emit, finish, turns, submit, input, streams, externalStart, externalSnapshot, createdTitles };
}

it('shows the sanitized error, clears stale output and retries only on demand without overwriting drafts', async () => {
  const { submit, turns, emit, finish, input } = await setup();
  fireEvent.change(screen.getByLabelText('Turn Skill'), { target: { value: 'skill.safe-execution' } });
  fireEvent.change(screen.getByLabelText('Subagent Preset'), { target: { value: 'readonly' } });
  await submit();
  expect(byName('Cancel Turn')).not.toBeNull();
  fireEvent.change(input, { target: { value: 'next draft' } });
  await act(async () => { emit('AssistantDelta', { delta_text: 'partial response', turn_id: 't1' }); });
  expect(screen.getByText('partial response')).toBeTruthy();
  await act(async () => { finish('AssistantTurnFailed'); });
  expect(screen.getByRole('alert').textContent).toContain('模型调用失败');
  expect(document.body.textContent).not.toContain('private provider detail');
  expect(screen.queryByText('partial response')).toBeNull();
  expect(byName('Cancel Turn')).toBeNull();
  expect(input.disabled).toBe(false);
  expect(turns).toHaveLength(1);
  fireEvent.change(screen.getByLabelText('Turn Skill'), { target: { value: '' } });
  fireEvent.change(screen.getByLabelText('Subagent Preset'), { target: { value: '' } });
  await act(async () => { fireEvent.click(byName('Retry')!); });
  expect(turns).toHaveLength(2);
  expect(turns[1]).toMatchObject({ session: 'A', body: {
    prompt: question, skill_names: ['skill.safe-execution'], subagent_preset: 'readonly',
  } });
  expect(input.value).toBe('next draft');
  expect(byName('Retry')).toBeNull();
  expect(byName('Cancel Turn')).not.toBeNull();
  await act(async () => { finish('AssistantTurnCompleted', 't2'); });
  expect(byName('Cancel Turn')).toBeNull();
  expect(screen.queryByRole('alert')).toBeNull();
});

it('handles a failure event before the submit response and releases the input', async () => {
  const { submit, turns, input } = await setup({ early: true });
  await submit();
  expect(byName('Cancel Turn')).toBeNull();
  expect(byName('Retry')).not.toBeNull();
  expect(screen.getByRole('alert').textContent).toContain('模型调用失败');
  fireEvent.change(input, { target: { value: 'different prompt' } });
  await act(async () => { fireEvent.click(byName('Send')!); });
  expect(turns[1]?.body.prompt).toBe('different prompt');
  expect(byName('Retry')).toBeNull();
});

it.each(['TurnCancelled', 'AssistantTurnCompleted'])('settles %s without offering a retry', async type => {
  const { submit, finish } = await setup();
  await submit();
  await act(async () => { finish(type); });
  expect(byName('Cancel Turn')).toBeNull();
  expect(byName('Retry')).toBeNull();
});

it('settles an engine CANCELED task without needing a separate assistant event', async () => {
  const { submit, emit } = await setup();
  await submit();
  await act(async () => { emit('TaskStateChanged', { task_id: 'task1', to_state: 'CANCELED' }); });
  expect(byName('Cancel Turn')).toBeNull();
  expect(byName('Retry')).toBeNull();
});

it('offers a new session for a restored interrupted failure with no live stream history', async () => {
  const { input, turns } = await setup({ interrupted: true });
  expect(input.disabled).toBe(true);
  expect(screen.getByRole('alert').textContent).toMatch(/interrupted/i);
  expect(turns).toHaveLength(0);
  await act(async () => { fireEvent.click(byName('Retry in new session')!); });
  expect(turns).toHaveLength(1);
  expect(turns[0]).toMatchObject({ session: 'B', body: { prompt: question } });
  expect(useWorkbenchStore.getState().activeSessionId).toBe('B');
  expect(screen.queryByRole('alert')).toBeNull();
});

it('does not carry failure, retry or late events from one session to another', async () => {
  const { submit, finish, emit, turns } = await setup();
  await submit();
  await act(async () => { finish('AssistantTurnFailed'); });
  expect(byName('Retry')).not.toBeNull();
  await act(async () => { await useWorkbenchStore.getState().selectSession('B'); });
  await act(async () => { emit('AssistantTurnFailed', { turn_id: 't1', display_message: 'stale' }); });
  expect(screen.queryByRole('alert')).toBeNull();
  expect(byName('Retry')).toBeNull();
  expect(turns).toHaveLength(1);
});

it('keeps the failure actionable if a slower snapshot still reports EXECUTING', async () => {
  const { submit, finish, turns } = await setup({ stale: true });
  await submit();
  await act(async () => { finish('AssistantTurnFailed'); });
  await act(async () => { fireEvent.click(byName('Retry')!); });
  expect(turns).toHaveLength(2);
});

it('restores only the latest failure message from the initial event replay', async () => {
  const { streams, turns } = await setup({ restored: true });
  await act(async () => {
    for (const [sequence_no, task_id, display_message] of [[3, 'other', 'stale'], [10, 'task0', '模型调用失败']] as const) {
      streams[0]!.onEvent({
        schema_version: 'zen.workbench.events/v1', event_type: 'AssistantTurnFailed',
        session_id: 'A', sequence_no, recorded_at: '2026-12-31T08:28:26Z',
        payload: { task_id, display_message, turn_id: 'old' },
      });
      expect(document.body.textContent).not.toContain('stale');
    }
  });
  expect(screen.getByRole('alert').textContent).toContain('模型调用失败');
  await act(async () => { fireEvent.click(byName('Retry')!); });
  expect(turns).toHaveLength(1);
  expect(turns[0]).toMatchObject({ session: 'A', body: { prompt: question } });
  expect(screen.queryByRole('alert')).toBeNull();
});

it('reconstructs the active partial response when switching back to a running session', async () => {
  const { streams, emit } = await setup({ running: true });
  await act(async () => {
    for (const [sequence_no, task_id, delta_text] of [[4, 'other', 'stale'], [10, 'task0', '可以使用']] as const) {
      streams[0]!.onEvent({
        schema_version: 'zen.workbench.events/v1', event_type: 'AssistantDelta',
        session_id: 'A', sequence_no, recorded_at: '2026-12-31T08:28:26Z',
        payload: { task_id, delta_text },
      });
    }
    emit('AssistantDelta', { task_id: 'task0', delta_text: '这些技能' });
  });
  expect(screen.getByTestId('live-stream-delta').textContent).toBe('可以使用这些技能');
});

it('settles a partial stream and shows only the preserved text after refresh', async () => {
  const { submit, finish } = await setup({ partial: true });
  await submit();
  await act(async () => { finish('AssistantTurnInterrupted'); });
  expect(screen.getByRole('alert').textContent).toContain('模型调用失败');
  expect(screen.getByText('saved partial')).toBeTruthy();
  expect(byName('Cancel Turn')).toBeNull();
  expect(byName('Retry')).not.toBeNull();
});

it('recovers the latest prompt behind tool and interrupted assistant messages on reload', async () => {
  const { turns } = await setup({ partial: true, restored: true });
  await act(async () => { fireEvent.click(byName('Retry')!); });
  expect(turns[0]?.body.prompt).toBe(question);
});

it.each([false, true])('isolates a different turn in the same session, transcript offline = %s', async offline => {
  const { submit, finish, externalStart, turns } = await setup();
  await submit();
  await act(async () => { finish('AssistantTurnFailed'); });
  await act(async () => { externalStart(offline); });
  expect(byName('Cancel Turn')).toBeNull();
  expect(byName('Retry')).toBeNull();
  await act(async () => { finish('AssistantTurnFailed', 'external'); });
  await act(async () => { fireEvent.click(byName('Retry')!); });
  expect(turns[1]?.body.prompt).toBe('external prompt');
});

it.each([
  { timing: 'after stream' },
  { timing: 'without stream' },
  { timing: 'before first refresh', externalBeforeSnapshot: true },
  { timing: 'after submission only', externalBeforeSnapshot: true, streamSubmission: true },
  { timing: 'with identical text', externalBeforeSnapshot: true, externalText: question },
  { timing: 'with identical text after submission only', externalBeforeSnapshot: true, externalText: question, streamSubmission: true },
])('retries the newer snapshot task $timing', async (scenario) => {
  const { submit, finish, externalSnapshot, turns } = await setup(scenario);
  fireEvent.change(screen.getByLabelText('Turn Skill'), { target: { value: 'skill.safe-execution' } });
  await submit();
  if (scenario.timing === 'after stream') await act(async () => { finish('AssistantTurnFailed'); });
  if (!scenario.externalBeforeSnapshot) await act(async () => { await externalSnapshot(); });
  await act(async () => { fireEvent.click(byName('Retry')!); });
  expect(turns[1]?.body.prompt).toBe(scenario.externalText ?? 'external prompt');
  expect(turns[1]?.body.skill_names).toBeUndefined();
});

it.each([question, 'new text'])('hides stale cancel when only the snapshot shows another prompt %s', async externalText => {
  const { submit, externalSnapshot } = await setup({ externalText });
  await submit();
  expect(byName('Cancel Turn')).not.toBeNull();
  await act(async () => { await externalSnapshot('EXECUTING'); });
  expect(byName('Cancel Turn')).toBeNull();
  expect(byName('Retry')).toBeNull();
});

it('uses a single-line Unicode title without modifying the recovered prompt', async () => {
  const restoredPrompt = '甲\n乙' + '中'.repeat(44) + '🐈最后一行';
  const { turns, createdTitles } = await setup({ interrupted: true, restoredPrompt });
  await act(async () => { fireEvent.click(byName('Retry in new session')!); });
  expect(createdTitles[0]).toBe('甲 乙' + '中'.repeat(44) + '🐈');
  expect(turns[0]?.body.prompt).toBe(restoredPrompt);
});

it('keeps the failed request options when the user subsequently interrupts the session', async () => {
  const { submit, finish, turns } = await setup();
  fireEvent.change(screen.getByLabelText('Turn Skill'), { target: { value: 'skill.safe-execution' } });
  await submit();
  await act(async () => { finish('AssistantTurnFailed'); });
  await act(async () => { fireEvent.click(byName('Interrupt')!); });
  await act(async () => { fireEvent.click(byName('Retry in new session')!); });
  expect(turns[1]).toMatchObject({ session: 'B', body: { prompt: question, skill_names: ['skill.safe-execution'] } });
});

it('restores a failed tool instead of leaving a running card on the current task', async () => {
  const { streams } = await setup({ running: true });
  await act(async () => {
    for (const [sequence_no, event_type] of [[8, 'ToolCallStarted'], [9, 'ToolCallFailed']] as const) {
      streams[0]!.onEvent({
        schema_version: 'zen.workbench.events/v1', event_type,
        session_id: 'A', sequence_no, recorded_at: '2026-12-31T08:28:26Z',
        payload: { task_id: 'task0', tool_name: 'shell', tool_call_id: 'call-1' },
      });
    }
  });
  expect(screen.getByRole('group', { name: 'shell' }).textContent).toContain('Tool call failed.');
  expect(screen.queryByText('Running')).toBeNull();
});
