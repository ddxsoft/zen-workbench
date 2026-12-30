import '@testing-library/jest-dom/vitest';
import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  TauriIpcTransport,
  type TauriChannelLike,
  type TauriSseChannelMessage,
  type TauriWorkbenchFetchRequest,
  type TauriWorkbenchFetchResponse,
  type TauriWorkbenchOpenSseRequest,
} from '@zen-agent/workbench-sdk';
import { useWorkbenchStore } from '@zen-agent/workbench-ui';
import { DesktopApp } from '../src/DesktopApp.js';
import {
  createDesktopBridgeFromPrimitives,
  type RecentWorkspaceDto,
  type SidecarStatusEvent,
  type WorkspaceReadyPayload,
} from '../src/desktop/bridge.js';

const summary = { managed_count: 1, external_count: 0, max_managed: 2 };

function recent(name: string): RecentWorkspaceDto {
  return {
    instance_id: 'ws_' + name, label: name, path: '/work/' + name,
    mode: 'stopped', last_opened_at: '2026-12-30T00:00:00Z',
  };
}

function response(request: TauriWorkbenchFetchRequest): TauriWorkbenchFetchResponse {
  const name = request.instance_id.slice(3);
  const session = {
    session_id: 'session-' + name, workspace_id: name,
    title: name + '-session', plan_mode: false, lifecycle_state: 'active',
  };
  const ok = (body: Record<string, unknown>) => ({
    status: 200, body: { schema_version: 'zen.workbench/v1', ...body },
  });
  const path = request.path.split('?')[0]!;
  switch (path) {
    case '/capabilities':
      return ok({
        workspace_id: name, edition: 'personal',
        features: { workspace_files: true, sse_events: true, memories: true, mcp_controls: true },
      });
    case '/sessions': return ok({ items: [session] });
    case '/sessions/' + session.session_id: return ok(session);
    case '/sessions/' + session.session_id + '/transcript':
      return ok({ items: [{ sequence_no: 1, role: 'user', text: name + '-message' }] });
    case '/sessions/' + session.session_id + '/files': return ok({ entries: [] });
    case '/sessions/' + session.session_id + '/interaction': return ok({ interaction: null });
    case '/sessions/' + session.session_id + '/shell-runs': return ok({ active: [], recent_completed: [] });
    case '/sessions/' + session.session_id + '/skills': return ok({ revision: 1, active_stage: null });
    case '/sessions/' + session.session_id + '/approvals':
    case '/skills/catalog':
    case '/approvals/remembered':
    case '/programs/runs':
      return ok({ items: [] });
    case '/mcp/servers':
      return ok({ items: [{
        server_id: name, display_name: name + '-mcp', enabled: true, transport: 'stdio',
        runtime_state: 'connected', descriptor_hint_conflicts: [],
      }] });
    case '/memories':
      return ok({ items: [{ memory_id: name, scope: 'workspace', title: name + '-memory', content: 'Notes' }] });
    case '/ops/execpolicy':
      return ok({ execpolicy_digest: name });
    case '/ops/metrics':
      return ok({
        schema_version: 'zen.ops.metrics/v1',
        llm_usage: { by_provider_model: [{ model: name + '-model', total_tokens: 55 }] },
      });
    default: throw new Error('Unexpected workbench request ' + path);
  }
}

// Only the OS/IPC boundary is simulated. The registry, transport, SDK client,
// Zustand store and all inspector panels are the production implementations.
function host() {
  const listeners = new Map<string, Set<(payload: unknown) => void>>();
  const streams = new Map<string, TauriChannelLike<TauriSseChannelMessage>>();
  const calls: Array<[string, Record<string, unknown>?]> = [];
  const requests = vi.fn(async (request: TauriWorkbenchFetchRequest) => response(request));
  let records = [recent('alpha'), recent('beta'), recent('gamma')];
  let activeId = 'ws_alpha';
  function persist(id: string): WorkspaceReadyPayload {
    const record = recent(id.slice(3));
    record.mode = 'managed';
    records = [record, ...records.filter((entry) => entry.instance_id !== id)];
    return { ...record, workspace_id: id.slice(3), recent_workspaces: records, sidecar_summary: summary };
  }
  function ready(id: string) {
    activeId = id;
    return persist(id);
  }
  const bootstrap = vi.fn(async () => ({
    active_workspace: ready('ws_alpha'), recent_workspaces: records, sidecar_summary: summary,
  }));
  const select = vi.fn(async (id: string) => {
    if (!records.some((item) => item.instance_id === id)) {
      throw { code: 'desktop.invalid_request', message: 'Unknown workspace', retryable: false };
    }
    return ready(id);
  });
  const remove = vi.fn(async (id: string) => {
    records = records.filter((item) => item.instance_id !== id);
  });
  const open = vi.fn(async (path: string) => ready('ws_' + path.split('/').at(-1)));
  const pickDirectory = vi.fn(async (): Promise<string | null> => '/work/new');
  const listen = async <T,>(name: string, handler: (event: { payload: T }) => void) => {
    const group = listeners.get(name) ?? new Set();
    const callback = (payload: unknown) => handler({ payload: payload as T });
    group.add(callback);
    listeners.set(name, group);
    return () => { group.delete(callback); };
  };
  async function dispatch(command: string, args: Record<string, unknown> = {}): Promise<unknown> {
    switch (command) {
      case 'desktop_bootstrap': return bootstrap();
      case 'desktop_switch_workspace': return select(String(args.instanceId));
      case 'desktop_restart_workspace': return ready(String(args.instanceId));
      case 'desktop_open_workspace': return open(String(args.path));
      case 'desktop_remove_recent_workspace': return remove(String(args.instanceId));
      case 'desktop_list_workspaces':
        return { active_instance_id: activeId, recent_workspaces: records, sidecar_summary: summary };
      case 'workbench_fetch':
        return requests(args.request as TauriWorkbenchFetchRequest);
      case 'workbench_open_sse': {
        const req = args.request as TauriWorkbenchOpenSseRequest;
        const channel = args.onEvent as TauriChannelLike<TauriSseChannelMessage>;
        streams.set(req.stream_id, channel);
        channel.onmessage?.({ kind: 'open' });
        return;
      }
      case 'workbench_close_sse':
        streams.delete(String(args.streamId));
        return;
      default: throw new Error('Unexpected IPC command ' + command);
    }
  }
  const bridge = createDesktopBridgeFromPrimitives({
    invoke: async <T,>(command: string, args?: Record<string, unknown>) => {
      calls.push([command, args]);
      return await dispatch(command, args) as T;
    },
    createChannel: () => ({ onmessage: null }),
    listen, pickDirectory,
  });
  function emit(event: string, payload?: unknown) {
    listeners.get('desktop://' + event)?.forEach((listener) => listener(payload));
  }
  function status(instance_id: string, status: SidecarStatusEvent['status']) {
    records = records.map((r) => r.instance_id === instance_id ? { ...r, mode: 'stopped' } : r);
    emit('sidecar-status', {
      instance_id, status, mode: 'stopped', message: 'exit 1', sidecar_summary: summary,
    } satisfies SidecarStatusEvent);
  }
  return {
    bridge, bootstrap, calls, emit, listeners, open, pickDirectory,
    persist, ready, remove, requests, select, status, streams,
  };
}

type Host = ReturnType<typeof host>;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((fulfill) => { resolve = fulfill; });
  return { promise, resolve };
}

function instanceSelect() {
  return screen.getByRole('combobox', { name: 'Workbench Instance' });
}

async function launch(native: Host) {
  const app = render(<DesktopApp bridge={native.bridge} />);
  await screen.findByText('alpha-session');
  expect(instanceSelect()).toHaveValue('ws_alpha');
  expect(native.streams.size).toBe(1);
  return app;
}

// Inspect every inserted subtree, including any removed before the next render.
let observer: MutationObserver;
const unlocks: Node[] = [];
beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  observer = new MutationObserver((records) => {
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (node instanceof Element && (node.matches('#wb-token') || node.querySelector('input[type="password"]'))) {
          unlocks.push(node);
        }
      }
    }
  });
  observer.observe(document.body, { childList: true, subtree: true });
});

afterEach(async () => {
  cleanup();
  await Promise.resolve();
  observer.disconnect();
  useWorkbenchStore.getState().stopEventStream();
  useWorkbenchStore.setState(useWorkbenchStore.getInitialState());
  expect(unlocks.splice(0)).toHaveLength(0);
});

describe('DesktopApp with the shared workbench', () => {
  it('preconnects before mounting, never exposing credentials in the DOM, storage or IPC', async () => {
    const native = host();
    const pending = deferred<TauriWorkbenchFetchResponse>();
    native.requests.mockImplementationOnce(() => pending.promise);
    render(<DesktopApp bridge={native.bridge} />);
    expect(screen.getByTestId('desktop-loading-view')).toBeInTheDocument();
    await waitFor(() => expect(native.requests).toHaveBeenCalledOnce());
    expect(screen.queryByText('Sessions')).toBeNull();
    expect(screen.queryByText(/unlock workbench/i)).toBeNull();
    pending.resolve(response(native.requests.mock.calls[0]![0]));
    expect(await screen.findByText('alpha-session')).toBeInTheDocument();
    expect(instanceSelect()).toHaveValue('ws_alpha');
    fireEvent.click(screen.getByText('MCP'));
    expect(await screen.findByText('alpha-mcp')).toBeInTheDocument();
    const store = useWorkbenchStore.getState();
    expect(store.client?.transport).toBeInstanceOf(TauriIpcTransport);
    expect(store.client?.transport.getCredentials()).toEqual({
      baseUrl: 'tauri://instance/ws_alpha', bearerToken: '',
    });
    expect(native.requests.mock.calls.filter(([req]) => req.path === '/sessions?limit=50')).toHaveLength(1);
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
    for (const text of [document.body.innerHTML, JSON.stringify(native.calls)]) {
      expect(text).not.toMatch(/bootstrap[_ ]token|Bearer |[a-f0-9]{64}/i);
    }
  });

  it('isolates sessions, MCP, memory and metrics when the shared selector changes', async () => {
    const native = host();
    await launch(native);
    const alpha = useWorkbenchStore.getState().client!;
    const [oldStream] = native.streams.keys();
    fireEvent.click(screen.getByText('MCP'));
    await screen.findByText('alpha-mcp');
    fireEvent.click(screen.getByText('Memory & Ops'));
    await screen.findByText('alpha-memory');
    await screen.findByText('alpha-model');
    const oldPanel = screen.getByTestId('ops-metrics-panel');
    fireEvent.change(instanceSelect(), { target: { value: 'ws_beta' } });
    expect(screen.getByTestId('desktop-loading-view')).toHaveTextContent('Switching to beta…');
    expect(oldPanel).not.toBeInTheDocument();
    expect((alpha.transport as TauriIpcTransport).isSuperseded).toBe(true);
    expect(native.calls).toContainEqual(['desktop_switch_workspace', { instanceId: 'ws_beta' }]);
    expect(native.calls).toContainEqual(['workbench_close_sse', { streamId: oldStream }]);
    expect(useWorkbenchStore.getState()).toMatchObject({
      client: null, connected: false, sessions: [], activeSession: null, activeSessionId: null,
      transcript: [], streamState: { events: [] }, pendingInteraction: null, pendingApprovals: [],
      programRuns: [], shellRuns: null, sessionSkills: null, skillCatalog: [], providerProfiles: null,
      providerStatus: null, providerModels: null, capabilities: null, streamAbort: null,
      bannerError: null, authNotice: null, sseStatus: 'idle',
    });
    await screen.findByText('beta-session');
    expect(useWorkbenchStore.getState().client).not.toBe(alpha);
    expect(instanceSelect()).toHaveValue('ws_beta');
    expect(screen.getByTestId('chat-timeline')).toHaveTextContent('beta-message');
    fireEvent.click(screen.getByText('Memory & Ops'));
    await screen.findByText('beta-memory');
    await screen.findByText('beta-model');
    expect(document.body).not.toHaveTextContent(/alpha-(session|message|model|memory)/);
    fireEvent.click(screen.getByText('MCP'));
    await screen.findByText('beta-mcp');
    expect(document.body).not.toHaveTextContent('alpha-mcp');
    expect(native.streams.size).toBe(1);
  });

  it('ignores an older native response after a faster tray selection', async () => {
    const native = host();
    await launch(native);
    const pending = deferred<WorkspaceReadyPayload>();
    native.select.mockImplementationOnce(() => pending.promise);
    fireEvent.change(instanceSelect(), { target: { value: 'ws_beta' } });
    act(() => native.emit('request-switch-workspace', { instance_id: 'ws_gamma' }));
    await screen.findByText('gamma-session');
    const current = useWorkbenchStore.getState().client;
    const live = [...native.streams.keys()];
    await act(async () => pending.resolve(native.ready('ws_beta')));
    expect(instanceSelect()).toHaveValue('ws_gamma');
    expect(useWorkbenchStore.getState().client).toBe(current);
    expect((await native.bridge.listWorkspaces()).active_instance_id).toBe('ws_gamma');
    expect([...native.streams.keys()]).toEqual(live);
    expect(native.requests.mock.calls.some(([r]) => r.instance_id === 'ws_beta')).toBe(false);
  });

  it('retires the connecting transport before a later selection can write the store', async () => {
    const native = host();
    await launch(native);
    const pending = deferred<TauriWorkbenchFetchResponse>();
    native.requests.mockImplementationOnce(() => pending.promise);
    act(() => native.emit('request-switch-workspace', { instance_id: 'ws_beta' }));
    await waitFor(() => expect(native.requests.mock.lastCall?.[0].instance_id).toBe('ws_beta'));
    const beta = useWorkbenchStore.getState().client!.transport as TauriIpcTransport;
    act(() => native.emit('request-switch-workspace', { instance_id: 'ws_gamma' }));
    await screen.findByText('gamma-session');
    expect(beta.isSuperseded).toBe(true);
    await act(async () => pending.resolve({ status: 401, body: null }));
    expect(instanceSelect()).toHaveValue('ws_gamma');
    expect(useWorkbenchStore.getState().activeSessionId).toBe('session-gamma');
    expect(native.streams.size).toBe(1);
  });

  it('does not reissue a switch when only the old reply was delayed', async () => {
    const native = host();
    await launch(native);
    const pending = deferred<WorkspaceReadyPayload>();
    const stale = native.ready('ws_beta');
    native.select.mockImplementationOnce(() => pending.promise);
    fireEvent.change(instanceSelect(), { target: { value: 'ws_beta' } });
    act(() => native.emit('request-switch-workspace', { instance_id: 'ws_gamma' }));
    await screen.findByText('gamma-session');
    await act(async () => pending.resolve(stale));
    expect(native.select.mock.calls).toEqual([['ws_beta'], ['ws_gamma']]);
    expect(instanceSelect()).toHaveValue('ws_gamma');
  });

  it('restores the latest selection if the stale activation landed before the latest IPC reply', async () => {
    const native = host();
    await launch(native);
    const beta = deferred<WorkspaceReadyPayload>();
    const gamma = deferred<WorkspaceReadyPayload>();
    native.select.mockImplementationOnce(() => beta.promise).mockImplementationOnce(() => gamma.promise);
    fireEvent.change(instanceSelect(), { target: { value: 'ws_beta' } });
    act(() => native.emit('request-switch-workspace', { instance_id: 'ws_gamma' }));
    const latest = native.ready('ws_gamma');
    await act(async () => beta.resolve(native.ready('ws_beta')));
    await act(async () => gamma.resolve(latest));
    await screen.findByText('gamma-session');
    expect((await native.bridge.listWorkspaces()).active_instance_id).toBe('ws_gamma');
    expect(instanceSelect()).toHaveValue('ws_gamma');
    expect(native.streams.size).toBe(1);
  });

  it('repairs a stale last folder even when the active slot is correct', async () => {
    const native = host();
    await launch(native);
    const beta = deferred<WorkspaceReadyPayload>();
    native.select.mockImplementationOnce(() => beta.promise);
    fireEvent.change(instanceSelect(), { target: { value: 'ws_beta' } });
    act(() => native.emit('request-switch-workspace', { instance_id: 'ws_gamma' }));
    await screen.findByText('gamma-session');
    await act(async () => beta.resolve(native.persist('ws_beta')));
    const list = await native.bridge.listWorkspaces();
    expect(list.active_instance_id).toBe('ws_gamma');
    expect(list.recent_workspaces[0]?.instance_id).toBe('ws_gamma');
    expect(native.streams.size).toBe(1);
  });

  it('reports a failed native correction without retiring the connected client', async () => {
    const native = host();
    await launch(native);
    const beta = deferred<WorkspaceReadyPayload>();
    native.select.mockImplementationOnce(() => beta.promise);
    fireEvent.change(instanceSelect(), { target: { value: 'ws_beta' } });
    act(() => native.emit('request-switch-workspace', { instance_id: 'ws_gamma' }));
    await screen.findByText('gamma-session');
    native.select.mockRejectedValueOnce(new Error('Workspace unavailable'));
    await act(async () => beta.resolve(native.ready('ws_beta')));
    expect(screen.queryByRole('alert')).toHaveTextContent('Workspace unavailable');
    expect(instanceSelect()).toHaveValue('ws_gamma');
    expect(native.streams.size).toBe(1);
  });

  it.each(['before', 'after'])(
    'refreshes both recent lists when removal completes %s the new session mounts', async (when) => {
      const native = host();
      await launch(native);
      const delayed = deferred<void>();
      const finishRemoval = native.remove.getMockImplementation()!;
      native.remove.mockImplementationOnce(async (id) => {
        await delayed.promise;
        await finishRemoval(id);
      });
      const selection = deferred<WorkspaceReadyPayload>();
      native.select.mockImplementationOnce(() => selection.promise);
      fireEvent.click(screen.getByRole('button', { name: /Workspace controls/ }));
      fireEvent.click(screen.getByRole('button', { name: /Remove beta/ }));
      act(() => native.emit('request-switch-workspace', { instance_id: 'ws_gamma' }));
      const snapshot = native.ready('ws_gamma');
      if (when === 'before') await act(async () => delayed.resolve());
      await act(async () => selection.resolve(snapshot));
      await screen.findByText('gamma-session');
      const live = [...native.streams.keys()];
      if (when === 'after') await act(async () => delayed.resolve());
      expect(screen.queryByRole('option', { name: 'beta' })).toBeNull();
      expect(instanceSelect()).toHaveValue('ws_gamma');
      fireEvent.click(screen.getByRole('button', { name: /Workspace controls/ }));
      expect(screen.queryByRole('button', { name: /Remove beta/ })).toBeNull();
      expect(live).toHaveLength(1);
      expect([...native.streams.keys()]).toEqual(live);
    }
  );

  it('offers other recent folders when native startup fails closed', async () => {
    const native = host();
    native.bootstrap.mockRejectedValueOnce({
      code: 'desktop.team_enforced', message: 'Personal mode required', retryable: false,
    });
    render(<DesktopApp bridge={native.bridge} />);
    expect(await screen.findByTestId('desktop-error-view')).toHaveTextContent('Fail-Closed Policy');
    expect(screen.queryByRole('button', { name: /retry|restart/i })).toBeNull();
    expect(native.requests).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole('button', { name: /beta/ }));
    await screen.findByText('beta-session');
  });

  it('turns an unrecoverable HTTP 401 into desktop recovery', async () => {
    const native = host();
    await launch(native);
    native.requests.mockResolvedValueOnce({
      status: 401, body: {
        schema_version: 'zen.workbench.error/v1', error: 'workbench.unauthenticated',
        message: 'expired', retryable: false,
      },
    });
    fireEvent.click(screen.getByText('MCP'));
    expect(await screen.findByTestId('desktop-error-view')).toHaveTextContent('desktop.unauthenticated');
    expect(screen.getByRole('button', { name: 'Restart Engine' })).toBeInTheDocument();
    expect(native.streams.size).toBe(0);
    expect(useWorkbenchStore.getState().connected).toBe(false);
  });

  it('intercepts a stream authentication failure or a disconnected store', async () => {
    const native = host();
    await launch(native);
    act(() => native.streams.values().next().value!.onmessage?.({
      kind: 'error', status: 401, code: 'workbench.unauthenticated', message: 'expired', retryable: false,
    }));
    await screen.findByText('desktop.unauthenticated');
    fireEvent.click(screen.getByRole('button', { name: 'Restart Engine' }));
    await screen.findByText('alpha-session');
    act(() => useWorkbenchStore.setState({ connected: false }));
    await screen.findByText('desktop.unauthenticated');
    expect(useWorkbenchStore.getState().client).toBeNull();
  });

  it('recovers from an active engine crash and ignores inactive crashes', async () => {
    const native = host();
    await launch(native);
    act(() => native.status('ws_beta', 'crashed'));
    expect(screen.getByText('alpha-session')).toBeInTheDocument();
    act(() => native.status('ws_alpha', 'crashed'));
    expect(await screen.findByTestId('desktop-error-view')).toHaveTextContent('exit 1');
    const diagnostics = screen.getByText('Diagnostics').closest('details');
    expect(diagnostics).not.toHaveAttribute('open');
    expect(diagnostics).toHaveTextContent('exit 1');
    expect(native.streams.size).toBe(0);
    fireEvent.click(screen.getByRole('button', { name: 'Restart Engine' }));
    await screen.findByText('alpha-session');
    expect(native.calls).toContainEqual(['desktop_restart_workspace', { instanceId: 'ws_alpha' }]);
    expect(native.streams.size).toBe(1);
  });

  it.each(['stopped', 'crashed'] as const)(
    'ignores a delayed %s event from the engine replaced during restart', async (status) => {
      const native = host();
      await launch(native);
      fireEvent.click(screen.getByRole('button', { name: /Workspace controls/ }));
      fireEvent.click(screen.getByRole('button', { name: 'Restart Engine' }));
      await screen.findByText('alpha-session');
      const live = [...native.streams.keys()];
      await act(async () => native.emit('sidecar-status', {
        instance_id: 'ws_alpha', status, mode: 'stopped', sidecar_summary: summary,
      }));
      await act(async () => native.emit('sidecar-status', {
        instance_id: 'ws_alpha', status: 'ready', mode: 'managed', sidecar_summary: summary,
      }));
      expect(screen.queryByTestId('desktop-error-view')).toBeNull();
      expect(instanceSelect()).toHaveValue('ws_alpha');
      expect([...native.streams.keys()]).toEqual(live);
    }
  );

  it('ignores an offline snapshot that arrives after a switch', async () => {
    const native = host();
    await launch(native);
    const list = deferred<Awaited<ReturnType<typeof native.bridge.listWorkspaces>>>();
    const snapshot = await native.bridge.listWorkspaces();
    native.bridge.listWorkspaces = () => list.promise;
    act(() => native.status('ws_alpha', 'crashed'));
    act(() => native.emit('request-switch-workspace', { instance_id: 'ws_beta' }));
    await screen.findByText('beta-session');
    await act(async () => list.resolve({ ...snapshot, recent_workspaces: [recent('alpha')] }));
    expect(screen.queryByTestId('desktop-error-view')).toBeNull();
    expect(instanceSelect()).toHaveValue('ws_beta');
  });

  it('uses folder and workspace requests from the tray and leaves a cancelled picker alone', async () => {
    const native = host();
    await launch(native);
    native.pickDirectory.mockResolvedValueOnce(null);
    const [stream] = native.streams.keys();
    await act(async () => native.emit('request-open-folder'));
    expect(native.open).not.toHaveBeenCalled();
    expect([...native.streams.keys()]).toEqual([stream]);
    act(() => native.emit('request-open-folder'));
    await screen.findByText('new-session');
    expect(native.calls).toContainEqual(['desktop_open_workspace', { path: '/work/new' }]);
    act(() => native.emit('request-switch-workspace', { instance_id: 'ws_beta' }));
    await screen.findByText('beta-session');
    expect(native.calls).toContainEqual(['desktop_switch_workspace', { instanceId: 'ws_beta' }]);
  });

  it('retries the failed folder instead of restarting the previous engine', async () => {
    const native = host();
    await launch(native);
    native.open.mockRejectedValueOnce({
      code: 'desktop.sidecar_start_timeout', message: 'Workspace startup timed out', retryable: true,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Open Workspace Folder' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    await screen.findByText('new-session');
    expect(native.open.mock.calls).toEqual([['/work/new'], ['/work/new']]);
    expect(native.calls.some(([cmd]) => cmd === 'desktop_restart_workspace')).toBe(false);
  });

  it('does not let a pending system picker take over a later tray selection', async () => {
    const native = host();
    const picker = deferred<string>();
    native.pickDirectory.mockImplementationOnce(() => picker.promise);
    await launch(native);
    fireEvent.click(screen.getByRole('button', { name: 'Open Workspace Folder' }));
    act(() => native.emit('request-switch-workspace', { instance_id: 'ws_beta' }));
    await screen.findByText('beta-session');
    await act(async () => picker.resolve('/late'));
    expect(native.open).not.toHaveBeenCalled();
    expect(instanceSelect()).toHaveValue('ws_beta');
  });

  it('offers reconnect after a failed preconnection to an external workspace', async () => {
    const native = host();
    const external = native.ready('ws_alpha');
    external.mode = 'attached_external';
    native.bootstrap.mockResolvedValueOnce({
      active_workspace: external, recent_workspaces: external.recent_workspaces, sidecar_summary: summary,
    });
    native.requests.mockRejectedValueOnce(new Error('offline'));
    render(<DesktopApp bridge={native.bridge} />);
    await screen.findByText('desktop.unavailable');
    expect(screen.queryByText('Restart Engine')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }));
    await screen.findByText('alpha-session');
    expect(native.calls).toContainEqual(['desktop_restart_workspace', { instanceId: 'ws_alpha' }]);
  });

  it('disposes delayed listeners and ignores workspaces that finish after unmount', async () => {
    const native = host();
    const stop = vi.fn();
    const registered = deferred<() => void>();
    const pending = deferred<WorkspaceReadyPayload>();
    native.bridge.onSidecarStatus = () => registered.promise;
    native.select.mockImplementationOnce(() => pending.promise);
    const app = await launch(native);
    act(() => native.emit('request-switch-workspace', { instance_id: 'ws_beta' }));
    app.unmount();
    await act(async () => {
      registered.resolve(stop);
      pending.resolve(native.ready('ws_beta'));
    });
    expect(stop).toHaveBeenCalledOnce();
    expect(useWorkbenchStore.getState().client).toBeNull();
    expect(native.streams.size).toBe(0);
  });

  it('removes an inactive workspace without closing or remounting the active session', async () => {
    const native = host();
    await launch(native);
    const select = instanceSelect();
    const original = useWorkbenchStore.getState();
    expect(screen.getByRole('option', { name: 'beta' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Workspace controls/ }));
    fireEvent.click(screen.getByRole('button', { name: /Remove beta/ }));
    await waitFor(() => expect(screen.queryByRole('option', { name: 'beta' })).toBeNull());
    expect(native.calls).toContainEqual(['desktop_remove_recent_workspace', { instanceId: 'ws_beta' }]);
    expect(instanceSelect()).toBe(select);
    expect(useWorkbenchStore.getState().registry).not.toBe(original.registry);
    expect(useWorkbenchStore.getState().client).toBe(original.client);
    expect(useWorkbenchStore.getState().streamAbort).toBe(original.streamAbort);
    expect(native.calls.some(([cmd]) => cmd === 'workbench_close_sse')).toBe(false);
    expect(native.streams.size).toBe(1);
  });

  it('keeps exactly one live stream and listener per event under StrictMode', async () => {
    const native = host();
    const app = render(<StrictMode><DesktopApp bridge={native.bridge} /></StrictMode>);
    await screen.findByText('alpha-session');
    await waitFor(() => {
      expect(native.streams.size).toBe(1);
      expect(useWorkbenchStore.getState().sseStatus).toBe('connected');
    });
    expect(native.bootstrap).toHaveBeenCalledOnce();
    expect([...native.listeners.values()].map((listeners) => listeners.size)).toEqual([1, 1, 1]);
    app.unmount();
    expect(native.streams.size).toBe(0);
    expect([...native.listeners.values()].every((listeners) => !listeners.size)).toBe(true);
    expect(useWorkbenchStore.getState().client).toBeNull();
  });

  it('detects an engine crash missed before the status listener was restored', async () => {
    const native = host();
    native.bridge.onSidecarStatus = vi.fn(native.bridge.onSidecarStatus)
      .mockRejectedValueOnce(new Error('Status listener unavailable'));
    await launch(native);
    act(() => native.status('ws_alpha', 'crashed'));
    expect(screen.getByText('alpha-session')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry desktop events' }));
    expect(await screen.findByTestId('desktop-error-view')).toHaveTextContent('desktop.sidecar_exited');
    expect(native.streams.size).toBe(0);
    fireEvent.click(screen.getByRole('button', { name: 'Restart Engine' }));
    await screen.findByText('alpha-session');
    expect(native.streams.size).toBe(1);
  });

  it('preserves early listener failures and retries only missing subscriptions', async () => {
    const native = host();
    const listen = vi.fn(native.bridge.onSidecarStatus)
      .mockRejectedValueOnce(new Error('Status listener unavailable'));
    const open = vi.fn(native.bridge.onRequestOpenFolder);
    native.bridge.onSidecarStatus = listen;
    native.bridge.onRequestOpenFolder = open;
    await launch(native);
    const live = [...native.streams.keys()];
    expect(screen.queryByRole('alert')).toHaveTextContent('Status listener unavailable');
    fireEvent.click(screen.getByRole('button', { name: 'Retry desktop events' }));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(listen).toHaveBeenCalledTimes(2);
    expect(open).toHaveBeenCalledOnce();
    expect([...native.streams.keys()]).toEqual(live);
    act(() => native.status('ws_alpha', 'crashed'));
    await screen.findByTestId('desktop-error-view');
  });
});
