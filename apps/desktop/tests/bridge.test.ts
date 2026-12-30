import { emit } from '@tauri-apps/api/event';
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';
import { describe, expect, it, vi } from 'vitest';
import {
  buildInstanceRegistry,
  createDesktopBridgeFromPrimitives,
  createTauriDesktopBridge,
  isFailClosedCode,
  normalizeDesktopError,
  type RecentWorkspaceDto,
} from '../src/desktop/bridge.js';

describe('desktop errors', () => {
  it('preserves structured errors and wraps other rejections', () => {
    const error = {
      code: 'desktop.invalid_service_config', message: 'Invalid service.json',
      retryable: false, details: 'Unexpected property',
    };
    expect(normalizeDesktopError(error)).toEqual(error);
    for (const value of ['unavailable', new Error('unavailable')]) {
      expect(normalizeDesktopError(value)).toEqual({
        code: 'desktop.unknown', message: 'unavailable', retryable: true, details: null,
      });
    }
    for (const value of [null, undefined, 42, { reason: 'failure' }]) {
      expect(normalizeDesktopError(value)).toEqual({
        code: 'desktop.unknown', message: expect.any(String), retryable: true, details: null,
      });
    }
  });

  it('keeps raw secrets and unexpected properties out of diagnostics', () => {
    const token = '0eF1'.repeat(16);
    const normalized = normalizeDesktopError({
      code: 'desktop.sidecar_exited', message: 'Bearer private-value', details: token,
      retryable: true, internal: token,
    });
    expect(normalized.message).toBe('Bearer [REDACTED]');
    expect(normalized.details).toBe('[REDACTED]');
    expect(JSON.stringify(normalized)).not.toContain(token);
    expect(normalizeDesktopError(new Error(token)).message).toBe('[REDACTED]');
  });

  it('distinguishes startup policy failures from recoverable engine errors', () => {
    for (const code of [
      'team_enforced', 'invalid_service_config', 'local_workbench_disabled',
      'non_loopback_config', 'discovery_invalid', 'discovery_oversized', 'sidecar_missing',
    ]) {
      expect(isFailClosedCode('desktop.' + code)).toBe(true);
    }
    expect(isFailClosedCode('desktop.sidecar_exited')).toBe(false);
    expect(isFailClosedCode('desktop.busy')).toBe(false);
  });
});

describe('desktop registry', () => {
  const recent: RecentWorkspaceDto[] = ['alpha', 'beta'].map((label) => ({
    instance_id: 'ws_' + label, label, path: '/projects/' + label,
    last_opened_at: '2026-12-30T00:00:00Z', mode: 'managed',
  }));

  it('builds distinct registries of token-free Tauri instances', () => {
    const first = buildInstanceRegistry(recent, 'ws_beta');
    expect(first.list()).toEqual(recent.map(({ instance_id: id, label }) => ({
      id, label, credentials: { baseUrl: 'tauri://instance/' + id, bearerToken: '' },
    })));
    expect(first.getActive()?.id).toBe('ws_beta');
    const second = buildInstanceRegistry(recent, 'ws_alpha');
    expect(second).not.toBe(first);
    expect(first.getActive()?.id).toBe('ws_beta');
  });

  it('keeps a just-opened workspace selectable before recents catch up', () => {
    expect(buildInstanceRegistry(recent, 'ws_new').getActive()).toMatchObject({
      id: 'ws_new', credentials: { baseUrl: 'tauri://instance/ws_new', bearerToken: '' },
    });
    expect(buildInstanceRegistry([], null).getActive()).toBeNull();
  });
});

describe('Tauri v2 desktop bridge', () => {
  it('wires the system folder dialog, event API and channel to the native bridge', async () => {
    const ipc = vi.fn(() => '/workspace');
    mockIPC(ipc, { shouldMockEvents: true });
    try {
      const bridge = createTauriDesktopBridge();
      expect(await bridge.pickWorkspaceFolder()).toBe('/workspace');
      expect(ipc).toHaveBeenCalledWith('plugin:dialog|open', {
        options: { directory: true, multiple: false, title: 'Open Workspace Folder' },
      });
      expect(bridge.createChannel()).toHaveProperty('onmessage');
      const selected = vi.fn();
      const unlisten = await bridge.onRequestSwitchWorkspace(selected);
      await emit('desktop://request-switch-workspace', { instance_id: 'ws_alpha' });
      await unlisten();
      await emit('desktop://request-switch-workspace', { instance_id: 'ws_beta' });
      expect(selected.mock.calls).toEqual([['ws_alpha']]);
    } finally {
      clearMocks();
    }
  });

  it('forwards commands, the directory selection and transport primitives', async () => {
    const invoke = vi.fn();
    const createChannel = () => ({ onmessage: null });
    const bridge = createDesktopBridgeFromPrimitives({
      invoke, createChannel, listen: vi.fn(), pickDirectory: async () => '/projects/a',
    });
    expect(bridge.invoke).toBe(invoke);
    expect(bridge.createChannel).toBe(createChannel);
    const path = await bridge.pickWorkspaceFolder();
    expect(path).toBe('/projects/a');
    await bridge.bootstrap();
    await bridge.openWorkspace(path!);
    await bridge.switchWorkspace('ws_a');
    await bridge.restartWorkspace('ws_b');
    await bridge.listWorkspaces();
    await bridge.removeRecentWorkspace('ws_c');
    expect(invoke.mock.calls).toEqual([
      ['desktop_bootstrap'],
      ['desktop_open_workspace', { path }],
      ['desktop_switch_workspace', { instanceId: 'ws_a' }],
      ['desktop_restart_workspace', { instanceId: 'ws_b' }],
      ['desktop_list_workspaces'],
      ['desktop_remove_recent_workspace', { instanceId: 'ws_c' }],
    ]);
  });

  it('unwraps native event payloads and hands back each unlisten function', async () => {
    const unlisten = vi.fn();
    const listeners = new Map<string, (payload: unknown) => void>();
    const listen = async <T>(name: string, handler: (event: { payload: T }) => void) => {
      listeners.set(name, (payload) => handler({ payload: payload as T }));
      return unlisten;
    };
    const bridge = createDesktopBridgeFromPrimitives({
      invoke: vi.fn(), createChannel: () => ({ onmessage: null }), listen,
      pickDirectory: async () => null,
    });
    const status = vi.fn();
    const open = vi.fn();
    const select = vi.fn();
    const unsubscribers = [
      await bridge.onSidecarStatus(status), await bridge.onRequestOpenFolder(open),
      await bridge.onRequestSwitchWorkspace(select),
    ];
    const crash = { instance_id: 'ws_a', status: 'crashed', message: 'exit 1' };
    listeners.get('desktop://sidecar-status')!(crash);
    listeners.get('desktop://request-open-folder')!(null);
    listeners.get('desktop://request-switch-workspace')!({ instance_id: 'ws_b' });
    expect(status).toHaveBeenCalledWith(crash);
    expect(open).toHaveBeenCalledWith();
    expect(select).toHaveBeenCalledWith('ws_b');
    for (const off of unsubscribers) off();
    expect(unlisten).toHaveBeenCalledTimes(3);
    expect(await bridge.pickWorkspaceFolder()).toBeNull();
  });
});
