import { describe, expect, it, vi } from 'vitest';
import {
  TauriIpcTransport,
  WorkbenchApiError,
  buildTauriInstanceBaseUrl,
  parseTauriInstanceBaseUrl,
  type TauriChannelLike,
  type TauriInvokeFn,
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
