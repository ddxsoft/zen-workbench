import { connectSessionEventStream } from '../src/sse/reducer.js';
import type { WorkbenchSseEvent } from '../src/types/events.js';
import contract from '../../../contracts/workbench-v1.openapi.json';
import { WorkbenchClient } from '../src/client.js';
import { describe, expect, it, vi } from 'vitest';
import {
  TauriIpcTransport,
  WorkbenchApiError,
  buildTauriInstanceBaseUrl,
  parseTauriInstanceBaseUrl,
  type TauriChannelLike,
  type TauriInvokeFn,
  type TauriWorkbenchFetchRequest,
  type TauriSseChannelMessage,
} from '../src/transport/index.js';

function createStubDeps() {
  // Vitest's ReturnType<T> erases the generic IPC result type.
  const mock = vi.fn<TauriInvokeFn>();
  const invoke = mock as typeof mock & TauriInvokeFn;
  const channels: Array<TauriChannelLike<TauriSseChannelMessage>> = [];
  const createChannel = vi.fn(<T>() => {
    const ch: TauriChannelLike<T> = { onmessage: null };
    channels.push(ch as unknown as TauriChannelLike<TauriSseChannelMessage>);
    return ch;
  });
  return { invoke, createChannel, channels };
}

describe('TauriIpcTransport credentials and lifecycle', () => {
  it('exposes kind=tauri and supportsCrossPortInstances=true', () => {
    const { invoke, createChannel } = createStubDeps();
    const transport = new TauriIpcTransport({ invoke, createChannel });

    expect(transport.kind).toBe('tauri');
    expect(transport.supportsCrossPortInstances).toBe(true);
    expect(transport.getCredentials()).toBeNull();
  });

  it('builds and parses opaque tauri://instance/<id> URIs and rejects invalid ones', () => {
    expect(buildTauriInstanceBaseUrl('ws_9f86d081884c7d65')).toBe(
      'tauri://instance/ws_9f86d081884c7d65'
    );
    expect(parseTauriInstanceBaseUrl('tauri://instance/ws_9f86d081884c7d65')).toBe(
      'ws_9f86d081884c7d65'
    );
    expect(() => buildTauriInstanceBaseUrl('../bad')).toThrow(WorkbenchApiError);
    for (const invalid of [
      '',
      '/api/workbench/v1',
      'http://127.0.0.1:43123/api/workbench/v1',
      'tauri://instance/',
      'tauri://instance/bad/slash',
      'tauri://instance/..',
      `tauri://instance/${'a'.repeat(65)}`,
    ]) {
      expect(parseTauriInstanceBaseUrl(invalid)).toBeNull();
    }
  });

  it('never retains bearerToken, fires onInstanceChange synchronously, and stops callbacks after markSuperseded', () => {
    const { invoke, createChannel } = createStubDeps();
    const changes: Array<[string | null, string | null]> = [];
    const transport = new TauriIpcTransport({
      invoke,
      createChannel,
      onInstanceChange: (prev, next) => changes.push([prev, next]),
    });

    transport.setCredentials({
      baseUrl: buildTauriInstanceBaseUrl('ws_alpha'),
      bearerToken: '0123456789abcdef'.repeat(4),
    });

    expect(transport.getCredentials()).toEqual({
      baseUrl: 'tauri://instance/ws_alpha',
      bearerToken: '',
    });
    expect(changes).toEqual([[null, 'ws_alpha']]);

    // Repeating same instance does not re-fire onInstanceChange
    transport.setCredentials({
      baseUrl: 'tauri://instance/ws_alpha',
      bearerToken: 'ignored',
    });
    expect(changes).toEqual([[null, 'ws_alpha']]);

    // Switching instance fires synchronously
    transport.setCredentials({
      baseUrl: 'tauri://instance/ws_beta',
      bearerToken: '',
    });
    expect(changes).toEqual([
      [null, 'ws_alpha'],
      ['ws_alpha', 'ws_beta'],
    ]);

    // Clearing credentials notifies with next=null
    transport.setCredentials(null);
    expect(transport.getCredentials()).toBeNull();
    expect(changes).toEqual([
      [null, 'ws_alpha'],
      ['ws_alpha', 'ws_beta'],
      ['ws_beta', null],
    ]);

    // Invalid baseUrl throws WorkbenchApiError(400)
    expect(() =>
      transport.setCredentials({
        baseUrl: 'http://127.0.0.1:43123/api/workbench/v1',
        bearerToken: '',
      })
    ).toThrow(WorkbenchApiError);

    // Superseded transport suppresses callbacks
    transport.markSuperseded();
    expect(transport.isSuperseded).toBe(true);
    transport.setCredentials({ baseUrl: 'tauri://instance/ws_gamma', bearerToken: '' });
    expect(changes).toHaveLength(3);
  });
});


describe('TauriIpcTransport.fetchJson', () => {
  it('forwards method, normalized path, query with .., body, and strips forbidden headers without sending any token', async () => {
    const { invoke, createChannel } = createStubDeps();
    invoke.mockResolvedValueOnce({
      status: 200,
      body: { schema_version: 'zen.workbench/v1', matches: [] },
    });

    const transport = new TauriIpcTransport({
      invoke,
      createChannel,
      generateId: () => 'req-fixed-1',
    });
    transport.setCredentials({
      baseUrl: 'tauri://instance/ws_1',
      bearerToken: 'should-never-be-sent',
    });

    const res = await transport.fetchJson<{ matches: unknown[] }>(
      'sessions/s1/files/search?q=..&limit=10',
      {
        method: 'GET',
        headers: {
          Authorization: 'Bearer forged',
          Origin: 'https://evil.example',
          Host: 'evil.example',
          Cookie: 'a=b',
          'X-Client-Trace': 'trace-1',
        },
      }
    );

    expect(res.matches).toEqual([]);
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith('workbench_fetch', {
      request: {
        request_id: 'req-fixed-1',
        instance_id: 'ws_1',
        method: 'GET',
        path: '/sessions/s1/files/search?q=..&limit=10',
        headers: { 'X-Client-Trace': 'trace-1' },
      },
    });
    const serialized = JSON.stringify(invoke.mock.calls);
    expect(serialized).not.toContain('should-never-be-sent');
    expect(serialized).not.toContain('forged');
  });

  it('maps zen.workbench.error/v1 envelopes, invokes onUnauthorized on 401, and handles 204 null bodies', async () => {
    const { invoke, createChannel } = createStubDeps();
    const onUnauthorized = vi.fn();
    invoke
      .mockResolvedValueOnce({ status: 204, body: null })
      .mockResolvedValueOnce({
        status: 409,
        body: {
          schema_version: 'zen.workbench.error/v1',
          error: 'workbench.conflict',
          message: 'stale revision',
          retryable: false,
        },
      })
      .mockResolvedValueOnce({
        status: 401,
        body: {
          schema_version: 'zen.workbench.error/v1',
          error: 'workbench.unauthenticated',
          message: 'token rotated',
          retryable: false,
        },
      });

    const transport = new TauriIpcTransport({ invoke, createChannel, onUnauthorized });
    transport.setCredentials({ baseUrl: 'tauri://instance/ws_1', bearerToken: '' });

    const emptyRes = await transport.fetchJson<Record<string, unknown>>('/sessions/s1/interrupt', {
      method: 'POST',
      body: {},
    });
    expect(emptyRes).toEqual({});
    expect(invoke.mock.calls[0]?.[1]).toMatchObject({ request: { method: 'POST', body: {} } });

    await expect(transport.fetchJson('/approvals/a1/respond', { method: 'POST', body: {} })).rejects.toMatchObject({
      status: 409,
      code: 'workbench.conflict',
      message: 'stale revision',
      retryable: false,
    });

    await expect(transport.fetchJson('/sessions')).rejects.toMatchObject({
      status: 401,
      code: 'workbench.unauthenticated',
    });
    expect(onUnauthorized).toHaveBeenCalledWith('ws_1');
    expect(transport.getCredentials()).toBeNull();
  });

  it('maps IPC failures to retryable 503 WorkbenchApiError and enforces AbortSignal cancellation', async () => {
    const { invoke, createChannel } = createStubDeps();
    const transport = new TauriIpcTransport({
      invoke,
      createChannel,
      generateId: () => 'req-abort-1',
    });
    transport.setCredentials({ baseUrl: 'tauri://instance/ws_1', bearerToken: '' });

    // Pre-aborted signal never invokes IPC
    const alreadyAborted = new AbortController();
    alreadyAborted.abort();
    await expect(
      transport.fetchJson('/capabilities', { signal: alreadyAborted.signal })
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(invoke).not.toHaveBeenCalled();

    // Mid-flight abort invokes workbench_abort_fetch
    let resolveFetch!: (val: unknown) => void;
    invoke.mockImplementation((cmd) => {
      if (cmd === 'workbench_fetch') {
        return new Promise((resolve) => {
          resolveFetch = resolve;
        });
      }
      return Promise.resolve(undefined);
    });

    const controller = new AbortController();
    const pending = transport.fetchJson('/capabilities', { signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    resolveFetch({ status: 200, body: { ok: true } });
    expect(invoke).toHaveBeenCalledWith('workbench_abort_fetch', { requestId: 'req-abort-1' });

    // Invoke rejection maps to 503 workbench.unavailable
    invoke.mockRejectedValueOnce(new Error('sidecar crashed'));
    await expect(transport.fetchJson('/capabilities')).rejects.toMatchObject({
      status: 503,
      code: 'workbench.unavailable',
      message: 'sidecar crashed',
      retryable: true,
    });
  });

  it('supports WorkbenchClient operations end-to-end and never issues IPC after markSuperseded', async () => {
    const { invoke, createChannel } = createStubDeps();
    invoke.mockResolvedValue({ status: 200, body: { schema_version: 'zen.workbench/v1' } });

    const transport = new TauriIpcTransport({ invoke, createChannel });
    transport.setCredentials({ baseUrl: 'tauri://instance/ws_prod', bearerToken: '' });
    const client = new WorkbenchClient(transport);

    await client.getCapabilities();
    await client.createSession({ title: 'Desktop' });
    await client.checkMcpServer('github_remote');
    await client.revokeMcpToolGrant('github_remote', 'mcp.github_remote.create/issue');
    await client.switchProviderModel({ model: 'gpt-4.1' });

    expect(invoke).toHaveBeenCalledTimes(5);
    expect(invoke.mock.calls[3]?.[1]).toMatchObject({
      request: {
        instance_id: 'ws_prod',
        method: 'DELETE',
        path: '/mcp/servers/github_remote/grants/mcp.github_remote.create%2Fissue',
      },
    });

    // After markSuperseded, fetchJson does not invoke IPC and stays unsettled (dropped on GC)
    transport.markSuperseded();
    let settled = false;
    void transport.fetchJson('/capabilities').then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      }
    );
    await Promise.resolve();
    expect(invoke).toHaveBeenCalledTimes(5);
    expect(settled).toBe(false);
  });

  it('requests session context as one encoded GET without a body', async () => {
    const { invoke, createChannel } = createStubDeps();
    invoke.mockResolvedValue({ status: 200, body: {} });
    const transport = new TauriIpcTransport({ invoke, createChannel });
    transport.setCredentials({ baseUrl: 'tauri://instance/ws', bearerToken: '' });
    const client = new WorkbenchClient(transport);
    expect(client.getSessionContext).toBeTypeOf('function');
    await client.getSessionContext('x/y ?#');
    expect(invoke).toHaveBeenCalledTimes(1);
    const request = invoke.mock.calls[0]?.[1]?.request as TauriWorkbenchFetchRequest;
    expect(request.method).toBe('GET');
    expect(request.path).toBe('/sessions/x%2Fy%20%3F%23/context');
    expect(request.body == null).toBe(true);
  });

  it('covers every REST method and route in the pinned OpenAPI contract', async () => {
    const { invoke, createChannel } = createStubDeps();
    invoke.mockResolvedValue({ status: 200, body: {} });
    const transport = new TauriIpcTransport({ invoke, createChannel });
    transport.setCredentials({ baseUrl: 'tauri://instance/ws', bearerToken: '' });
    const c = new WorkbenchClient(transport);
    const id = 'item';
    await Promise.all([
      c.getCapabilities(), c.listSessions(), c.createSession(), c.getSession(id), c.getSessionContext(id),
      c.getSessionTranscript(id), c.submitTurn(id, { prompt: 'hi' }), c.cancelTurn(id, id),
      c.interruptSession(id), c.setPlanMode(id, { enabled: true }),
      c.listSessionApprovals(id), c.getApproval(id), c.listRememberedApprovals(),
      c.revokeRememberedApproval(id), c.respondApproval(id, { decision: 'deny' }),
      c.getPendingInteraction(id),
      c.resolveInteraction(id, id, { revision: 1, decision: { kind: 'answer_text', text: 'ok' } }),
      c.listSkillCatalog(), c.listSessionSkills(id), c.prepareSessionSkill(id, { skill_name: id }),
      c.confirmSessionSkill(id, { skill_name: id, proposal_id: id, expected_revision: 1 }),
      c.setSessionSkillStage(id, { stage: null, expected_revision: 1 }),
      c.detachSessionSkill(id, id, 1), c.listMcpServers(),
      c.getMcpServerConfig(id),
      c.upsertMcpServerConfig(id, { expected_revision: 0, transport: 'stdio' }),
      c.deleteMcpServerConfig(id, 0),
      c.checkMcpServer(id),
      c.revokeMcpServerGrants(id), c.revokeMcpToolGrant(id, id), c.listMcpGrants(id),
      c.listPrograms(), c.listProgramRuns(), c.listShellRuns(id), c.cancelShellRun(id, id),
      c.readOutputArtifact(id, id), c.getOpsMetrics(), c.getOpsExecpolicy(),
      c.getProviderStatus(), c.listProviderModels(), c.switchProviderModel({ model: id }),
      c.listProviderProfiles(), c.switchProviderProfile({ profile_name: id }),
      c.upsertProviderProfile(id, {
        provider: id,
        default_model: id,
        models: [{ model: id, display_name: id, supports_tools: true, supports_streaming: true }],
      }),
      c.deleteProviderProfile(id, 1), c.testProviderProfile(id),
      c.getZenKbConfig(),
      c.updateZenKbConfig({
        expected_revision: 0,
        enabled: false,
        base_url: '',
        auth_mode: 'bearer_env',
        retrieval: { mode: 'hybrid', top_k: 8, score_threshold: 0.35, timeout_ms: 10000, include_citations: true },
      }),
      c.testZenKbConfig(), c.listZenKbCollections(),
      c.getWebSearchConfig(),
      c.updateWebSearchConfig({
        expected_revision: 0,
        enabled: false,
        provider: 'tavily',
        endpoint: 'https://api.tavily.com',
        max_results: 5,
        safe_search: 'moderate',
      }),
      c.testWebSearchConfig(),
      c.getSkillsConfig(),
      c.updateSkillsConfig({
        expected_revision: 0,
        auto_refresh_catalog: true,
      }),
      c.listSessionFiles(id), c.readSessionFileContent(id, { path: id }),
      c.searchSessionFiles(id, { q: id }), c.listMemories(),
      c.rememberMemory({ scope: id, title: id, content: id }),
      c.recallMemories({ query_text: id }), c.deleteMemory(id),
    ]);

    const expected = Object.entries(contract.paths).flatMap(([path, ops]) =>
      path.endsWith('/events') ? [] : Object.keys(ops).map(method =>
        method.toUpperCase() + ' ' + path.replace(/\{[^}]+\}/g, id)
      )
    );
    const actual = invoke.mock.calls.map(([cmd, args]) => {
      expect(cmd).toBe('workbench_fetch');
      const request = args?.request as TauriWorkbenchFetchRequest;
      expect(request.instance_id).toBe('ws');
      return request.method + ' /api/workbench/v1' + request.path.split('?')[0];
    });
    expect(actual).toHaveLength(62);
    expect(actual.sort()).toEqual(expected.sort());
  });

  it('reports missing credentials locally and cleans up after HTTP and IPC errors', async () => {
    const { invoke, createChannel } = createStubDeps();
    const transport = new TauriIpcTransport({ invoke, createChannel });
    await expect(transport.fetchJson('/sessions')).rejects.toMatchObject({ status: 401 });
    expect(invoke).not.toHaveBeenCalled();
    transport.setCredentials({ baseUrl: 'tauri://instance/ws', bearerToken: '' });
    const controller = new AbortController();
    invoke.mockResolvedValueOnce({ status: 502, raw_error_text: ' offline ' })
      .mockRejectedValueOnce(new Error('offline'));
    for (const status of [502, 503]) {
      await expect(transport.fetchJson('/sessions', { signal: controller.signal }))
        .rejects.toMatchObject({ status, message: 'offline', retryable: true });
    }
    controller.abort();
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it('suppresses late 401s and cancellation IPC once superseded', async () => {
    const { invoke, createChannel } = createStubDeps();
    const onUnauthorized = vi.fn();
    const transport = new TauriIpcTransport({ invoke, createChannel, onUnauthorized });
    transport.setCredentials({ baseUrl: 'tauri://instance/ws', bearerToken: '' });
    invoke.mockResolvedValueOnce({ status: 401, body: null });
    const controller = new AbortController();
    const settled = vi.fn();
    void transport.fetchJson('/sessions', { signal: controller.signal }).then(settled, settled);
    transport.markSuperseded();
    controller.abort();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(onUnauthorized).not.toHaveBeenCalled();
    expect(settled).not.toHaveBeenCalled();
  });
});

describe('TauriIpcTransport.openEventStream', () => {
  it('stays pending after invoke resolves until channel closes, delivering open and events including WatchCursorOutOfRange', async () => {
    const { invoke, createChannel, channels } = createStubDeps();
    invoke.mockResolvedValue(undefined);

    const transport = new TauriIpcTransport({
      invoke,
      createChannel,
      generateId: () => 'sse-1',
    });
    transport.setCredentials({ baseUrl: 'tauri://instance/ws_1', bearerToken: '' });

    const controller = new AbortController();
    const onOpen = vi.fn();
    const events: WorkbenchSseEvent[] = [];
    const onError = vi.fn();

    let settled = false;
    const streamPromise = transport
      .openEventStream('/sessions/s1/events', {
        lastEventId: '42',
        signal: controller.signal,
        onOpen,
        onEvent: (ev) => events.push(ev),
        onError,
      })
      .then(() => {
        settled = true;
      });

    // Wait a couple of microtasks — openEventStream MUST remain pending!
    await Promise.resolve();
    await Promise.resolve();
    expect(settled).toBe(false);
    expect(invoke).toHaveBeenCalledWith('workbench_open_sse', {
      request: {
        stream_id: 'sse-1',
        instance_id: 'ws_1',
        path: '/sessions/s1/events',
        last_event_id: '42',
      },
      onEvent: channels[0],
    });

    channels[0]?.onmessage?.({ kind: 'open' });
    expect(onOpen).toHaveBeenCalledTimes(1);

    channels[0]?.onmessage?.({
      kind: 'event',
      event: {
        schema_version: 'zen.workbench.events/v1',
        session_id: 's1',
        sequence_no: 43,
        event_type: 'TurnDelta',
        payload: { text: 'hello' },
        recorded_at: '2026-12-30T10:00:00Z',
      },
    });
    channels[0]?.onmessage?.({
      kind: 'event',
      event: {
        schema_version: 'zen.workbench.events/v1',
        session_id: '',
        sequence_no: 0,
        event_type: 'WatchCursorOutOfRange',
        payload: {},
        recorded_at: '',
      },
    });
    expect(events).toHaveLength(2);
    expect(events[1]?.event_type).toBe('WatchCursorOutOfRange');
    expect(settled).toBe(false);

    channels[0]?.onmessage?.({ kind: 'closed' });
    await streamPromise;
    expect(settled).toBe(true);
    expect(onError).not.toHaveBeenCalled();
  });

  it('calls workbench_close_sse on abort (including abort before invoke settles) without firing onError', async () => {
    const { invoke, createChannel } = createStubDeps();
    let resolveOpen!: () => void;
    invoke.mockImplementation((cmd) => {
      if (cmd === 'workbench_open_sse') {
        return new Promise<void>((resolve) => {
          resolveOpen = resolve;
        });
      }
      return Promise.resolve(undefined);
    });

    const transport = new TauriIpcTransport({
      invoke,
      createChannel,
      generateId: () => 'sse-early-abort',
    });
    transport.setCredentials({ baseUrl: 'tauri://instance/ws_1', bearerToken: '' });

    const controller = new AbortController();
    const onError = vi.fn();
    const streamPromise = transport.openEventStream('/sessions/s1/events', {
      signal: controller.signal,
      onEvent: () => {},
      onError,
    });

    // Abort BEFORE workbench_open_sse invoke resolves
    controller.abort();
    await streamPromise;
    resolveOpen();
    await Promise.resolve();

    expect(invoke).toHaveBeenCalledWith('workbench_close_sse', { streamId: 'sse-early-abort' });
    expect(onError).not.toHaveBeenCalled();
  });

  it('propagates channel errors and triggers onUnauthorized on 401 workbench.unauthenticated', async () => {
    const { invoke, createChannel, channels } = createStubDeps();
    invoke.mockResolvedValue(undefined);
    const onUnauthorized = vi.fn();

    const transport = new TauriIpcTransport({
      invoke,
      createChannel,
      onUnauthorized,
      generateId: () => 'sse-401',
    });
    transport.setCredentials({ baseUrl: 'tauri://instance/ws_1', bearerToken: '' });

    const controller = new AbortController();
    const errors: WorkbenchApiError[] = [];
    const p = transport.openEventStream('/sessions/s1/events', {
      signal: controller.signal,
      onEvent: () => {},
      onError: (err) => errors.push(err),
    });

    channels[0]?.onmessage?.({
      kind: 'error',
      status: 401,
      code: 'workbench.unauthenticated',
      message: 'expired',
      retryable: false,
    });
    await p;

    expect(errors).toHaveLength(1);
    expect(errors[0]).toBeInstanceOf(WorkbenchApiError);
    expect(errors[0]?.status).toBe(401);
    expect(onUnauthorized).toHaveBeenCalledWith('ws_1');
  });

  it('integrates with connectSessionEventStream without triggering reconnect storms while open', async () => {
    const { invoke, createChannel, channels } = createStubDeps();
    invoke.mockResolvedValue(undefined);

    let seq = 0;
    const transport = new TauriIpcTransport({
      invoke,
      createChannel,
      generateId: () => `sse-conn-${++seq}`,
    });
    transport.setCredentials({ baseUrl: 'tauri://instance/ws_1', bearerToken: '' });

    const controller = new AbortController();
    const statuses: string[] = [];
    const received: WorkbenchSseEvent[] = [];

    const loop = connectSessionEventStream({
      transport,
      sessionId: 'sess-1',
      signal: controller.signal,
      onStatusChange: (s) => statuses.push(s),
      onEvent: (ev) => received.push(ev),
    });

    await Promise.resolve();
    channels[0]?.onmessage?.({ kind: 'open' });
    channels[0]?.onmessage?.({
      kind: 'event',
      event: {
        schema_version: 'zen.workbench.events/v1',
        session_id: 'sess-1',
        sequence_no: 7,
        event_type: 'TurnDelta',
        payload: { text: 'ok' },
        recorded_at: '2026-12-30T10:00:00Z',
      },
    });

    // Give microtasks a turn — must still be only 1 openEventStream call (no reconnect storm!)
    await Promise.resolve();
    await Promise.resolve();
    expect(channels).toHaveLength(1);
    expect(received).toHaveLength(1);

    controller.abort();
    await loop;

    expect(invoke).toHaveBeenCalledWith('workbench_close_sse', { streamId: 'sse-conn-1' });
    expect(statuses.at(-1)).toBe('closed');
  });

  it('does not open IPC for aborted or unauthenticated streams', async () => {
    const { invoke, createChannel } = createStubDeps();
    const transport = new TauriIpcTransport({ invoke, createChannel });
    const onError = vi.fn();
    const options = { signal: AbortSignal.abort(), onEvent: vi.fn(), onError };
    await transport.openEventStream('/events', options);
    expect(onError).not.toHaveBeenCalled();
    await transport.openEventStream('/events', { ...options, signal: new AbortController().signal });
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ status: 401 }));
    expect(invoke).not.toHaveBeenCalled();
    expect(createChannel).not.toHaveBeenCalled();
  });

  it('routes synchronous channel creation failures through the reconnect error callback', async () => {
    const { invoke, createChannel } = createStubDeps();
    createChannel.mockImplementationOnce(() => { throw new Error('channel unavailable'); });
    const transport = new TauriIpcTransport({ invoke, createChannel });
    transport.setCredentials({ baseUrl: 'tauri://instance/ws', bearerToken: '' });
    const onError = vi.fn();
    await transport.openEventStream('/events', {
      signal: new AbortController().signal, onEvent: vi.fn(), onError,
    });
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({
      status: 503, code: 'workbench.unavailable', retryable: true,
    }));
    expect(invoke).not.toHaveBeenCalled();
  });

  it('reports rejected open once, then ignores late messages and abort', async () => {
    const { invoke, createChannel, channels } = createStubDeps();
    invoke.mockRejectedValueOnce(new Error('offline'));
    const transport = new TauriIpcTransport({ invoke, createChannel });
    transport.setCredentials({ baseUrl: 'tauri://instance/ws', bearerToken: '' });
    const controller = new AbortController();
    const onError = vi.fn();
    const onOpen = vi.fn();
    const stream = transport.openEventStream('sessions/s/events', {
      signal: controller.signal, onOpen, onEvent: vi.fn(), onError,
    });
    const deliver = channels[0]?.onmessage;
    await stream;
    deliver?.({ kind: 'open' });
    controller.abort();
    expect(onOpen).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({
      status: 503, code: 'workbench.unavailable', message: 'offline', retryable: true,
    }));
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke.mock.calls[0]?.[1]?.request).toMatchObject({ path: '/sessions/s/events' });
  });

  it('closes only active streams on supersession before UI teardown, then stays silent', async () => {
    const { invoke, createChannel, channels } = createStubDeps();
    invoke.mockResolvedValue(undefined);
    let seq = 0;
    const transport = new TauriIpcTransport({ invoke, createChannel, generateId: () => String(++seq) });
    transport.setCredentials({ baseUrl: 'tauri://instance/ws', bearerToken: '' });
    const controller = new AbortController();
    const options = {
      signal: controller.signal, onOpen: vi.fn(), onEvent: vi.fn(), onError: vi.fn(),
    };
    const closed = transport.openEventStream('/events', options);
    channels[0]?.onmessage?.({ kind: 'closed' });
    await closed;
    const active = transport.openEventStream('/events', options);
    invoke.mockReturnValueOnce(new Promise(() => {}));
    const opening = transport.openEventStream('/events', options);
    const deliver = channels[1]?.onmessage;
    transport.markSuperseded();
    expect(invoke.mock.calls.slice(3)).toEqual([
      ['workbench_close_sse', { streamId: '2' }],
      ['workbench_close_sse', { streamId: '3' }],
    ]);

    transport.markSuperseded();
    deliver?.({ kind: 'open' });
    deliver?.({ kind: 'closed' });
    controller.abort();
    await Promise.all([active, opening, transport.openEventStream('/events', options)]);
    expect(invoke).toHaveBeenCalledTimes(5);
    expect(options.onOpen).not.toHaveBeenCalled();
    expect(options.onError).not.toHaveBeenCalled();
  });
});
