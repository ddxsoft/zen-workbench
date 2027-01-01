import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { WorkbenchApiError, type WorkbenchClient, type CapabilitiesResponse } from '@zen-agent/workbench-sdk';
import { useWorkbenchStore as store } from '../../store/workbenchStore.js';
import { SessionSidebar } from '../sessions/SessionSidebar.js';

const partial = {
  state: 'partial', estimated_input_units: 5401, actual_input_tokens: null,
  hard_input_limit_units: 5401, source_units: null, drop_reasons: [],
  saved_units: null, constraint_coverage: null,
};
const known = {
  ...partial, state: 'available', estimated_input_units: 0, actual_input_tokens: 0,
  source_units: { protocol: 0 }, constraint_coverage: { verified: 0, required: 0 },
  saved_units: 0,
};
const capabilities = (flag?: boolean) => ({
  edition: 'personal', workspace_id: 'ws', features: { session_context_read: flag },
} as CapabilitiesResponse);
const session = (id: string) => ({
  session_id: id, workspace_id: 'ws', schema_version: 'zen.workbench/v1' as const,
});
const trigger = () => screen.getByRole('button', { name: 'Session context' });
const open = () => fireEvent.click(trigger());
const close = () => fireEvent.click(screen.getByRole('button', { name: 'Close' }));

function mount(data: unknown) {
  const getSessionContext = vi.fn().mockResolvedValue(data);
  const client = { getSessionContext, transport: { setCredentials: vi.fn() } } as unknown as WorkbenchClient;
  store.setState({
    connected: true, client, capabilities: capabilities(true), sessions: [session('a'), session('b')],
    activeSessionId: 'a', activeSession: session('a'),
  });
  render(<SessionSidebar />);
  return getSessionContext;
}

afterEach(() => {
  cleanup();
  store.setState(store.getInitialState(), true);
});

it('only reads on demand and distinguishes missing evidence from zero', async () => {
  const read = mount(partial);
  expect(read).not.toHaveBeenCalled();
  open();
  await screen.findByText('Partial');
  expect(read.mock.calls[0]?.[0]).toBe('a');
  expect(screen.getAllByText('5,401 units')).toHaveLength(2);
  expect(screen.getAllByText('Unknown')).toHaveLength(4);
  expect(screen.queryByText('0 tokens')).toBeNull();
});

it('keeps genuine zeros and marks a zero denominator N/A', async () => {
  mount(known);
  open();
  await screen.findByText('0 tokens');
  expect(screen.getAllByText('0 units')).toHaveLength(3);
  expect(screen.getByText('N/A (0 / 0)')).toBeTruthy();
});

it('preserves negative savings and maps only known labels', async () => {
  mount({ ...known, saved_units: -42, raw_event: 'PRIVATE',
    drop_reasons: [{ reason: 'history_removed', count: 2 }] });
  open();
  await screen.findByText('-42 units');
  expect(screen.getByText('History removed')).toBeTruthy();
  expect(document.body.textContent).not.toContain('PRIVATE');
});

it('clears on close, rejects forbidden responses and hides when capability is withdrawn', async () => {
  const read = mount(partial);
  open();
  await screen.findByText('Partial');
  close();
  read.mockRejectedValueOnce(new WorkbenchApiError(403, 'denied', 'PRIVATE', false));
  open();
  await screen.findByText('Unable to read session context.');
  expect(document.body.textContent).not.toMatch(/PRIVATE|5,401/);
  for (const flag of [false, undefined]) {
    act(() => store.setState({ capabilities: capabilities(flag) }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByText('Session context')).toBeNull();
  }
});

it('ignores the late result of a previous session and clears on logout', async () => {
  let resolve!: (data: unknown) => void;
  const read = mount(known);
  read.mockReturnValueOnce(new Promise((done) => { resolve = done; }));
  open();
  act(() => store.setState({ activeSessionId: 'b', activeSession: session('b') }));
  expect(screen.queryByRole('dialog')).toBeNull();
  open();
  await screen.findByText('0 tokens');
  await act(async () => resolve(partial));
  expect(screen.getByText('0 tokens')).toBeTruthy();
  expect(screen.queryByText('Partial')).toBeNull();
  act(() => store.setState({ connected: false }));
  expect(screen.queryByText('0 tokens')).toBeNull();
});

it.each([
  { state: 'PRIVATE' }, { source_units: { PRIVATE: 1 } },
  { drop_reasons: [{ reason: 'PRIVATE', count: 2 }] },
  { saved_units: 'PRIVATE' }, { actual_input_tokens: -5 },
  { constraint_coverage: { verified: 4, required: 1 } },
])('rejects malformed evidence without rendering its contents', async (bad) => {
  mount({ ...known, ...bad });
  open();
  await screen.findByText('Unable to read session context.');
  expect(document.body.textContent).not.toMatch(/PRIVATE|5,401/);
});

it('clears open evidence when the session is missing despite a retained snapshot', async () => {
  mount(known);
  open();
  await screen.findByText('0 tokens');
  act(() => store.setState({ sessionMissing: true }));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.queryByText('Session context')).toBeNull();
});

it('drops in-flight access on client and host replacement for the same session', async () => {
  const read = mount(known);
  read.mockReturnValue(new Promise(() => {}));
  open();
  const oldSignal = read.mock.calls[0]?.[1] as AbortSignal;
  const replacement = { ...store.getState().client! } as WorkbenchClient;
  act(() => store.setState({ client: replacement }));
  expect(oldSignal.aborted).toBe(true);
  expect(screen.queryByRole('dialog')).toBeNull();
  open();
  const nextSignal = read.mock.calls[1]?.[1] as AbortSignal;
  act(() => store.setState({ host: () => ({ canSubmit: false }) }));
  expect(nextSignal.aborted).toBe(true);
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('clears a previously authorized view on a 401 without exposing the server message', async () => {
  const read = mount(known);
  open();
  await screen.findByText('0 tokens');
  close();
  read.mockRejectedValueOnce(new WorkbenchApiError(401, 'expired', 'PRIVATE', false));
  open();
  await waitFor(() => expect(store.getState().connected).toBe(false));
  expect(store.getState().authNotice).not.toContain('PRIVATE');
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('uses the host document language for labels and values', async () => {
  document.documentElement.lang = 'zh-CN';
  try {
    mount(known);
    fireEvent.click(screen.getByRole('button', { name: '会话上下文' }));
    await screen.findByText('协议开销');
    expect(screen.getByText('不适用 (0 / 0)')).toBeTruthy();
  } finally {
    document.documentElement.removeAttribute('lang');
  }
});

it('shows no metrics for unavailable evidence', async () => {
  mount({ ...partial, state: 'unavailable', hard_input_limit_units: null, estimated_input_units: null });
  open();
  await screen.findByText('No context evidence available.');
  expect(screen.queryByText('Unknown')).toBeNull();
});
