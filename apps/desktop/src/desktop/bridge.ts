import { Channel, invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { open } from '@tauri-apps/plugin-dialog';
import {
  AgentInstanceRegistry,
  buildTauriInstanceBaseUrl,
  type TauriChannelLike,
  type TauriInvokeFn,
} from '@zen-agent/workbench-sdk';

export type SidecarMode = 'managed' | 'attached_external' | 'stopped';

export interface SidecarSummaryDto {
  managed_count: number;
  external_count: number;
  max_managed: number;
}

export interface RecentWorkspaceDto {
  instance_id: string;
  label: string;
  path: string;
  last_opened_at: string;
  mode: SidecarMode;
}

export interface WorkspaceReadyPayload {
  instance_id: string;
  label: string;
  path: string;
  workspace_id: string;
  mode: SidecarMode;
  recent_workspaces: RecentWorkspaceDto[];
  sidecar_summary: SidecarSummaryDto;
}

export interface DesktopBootstrapPayload {
  active_workspace: WorkspaceReadyPayload;
  recent_workspaces: RecentWorkspaceDto[];
  sidecar_summary: SidecarSummaryDto;
}

export interface WorkspaceListPayload {
  active_instance_id: string | null;
  recent_workspaces: RecentWorkspaceDto[];
  sidecar_summary: SidecarSummaryDto;
}

export interface DesktopErrorPayload {
  code: string;
  message: string;
  retryable: boolean;
  details?: string | null;
}

export interface SidecarStatusEvent {
  instance_id: string;
  mode: SidecarMode;
  status: 'ready' | 'draining' | 'crashed' | 'stopped';
  message?: string | null;
  sidecar_summary: SidecarSummaryDto;
}

export type UnlistenFn = () => void;

export interface DesktopHostBridge {
  readonly invoke: TauriInvokeFn;
  readonly createChannel: <T>() => TauriChannelLike<T>;
  bootstrap(): Promise<DesktopBootstrapPayload>;
  openWorkspace(path: string): Promise<WorkspaceReadyPayload>;
  switchWorkspace(instanceId: string): Promise<WorkspaceReadyPayload>;
  restartWorkspace(instanceId: string): Promise<WorkspaceReadyPayload>;
  listWorkspaces(): Promise<WorkspaceListPayload>;
  removeRecentWorkspace(instanceId: string): Promise<void>;
  pickWorkspaceFolder(): Promise<string | null>;
  onSidecarStatus(handler: (event: SidecarStatusEvent) => void): Promise<UnlistenFn>;
  onRequestOpenFolder(handler: () => void): Promise<UnlistenFn>;
  onRequestSwitchWorkspace(handler: (instanceId: string) => void): Promise<UnlistenFn>;
}

interface DesktopPrimitives {
  invoke: TauriInvokeFn;
  createChannel: DesktopHostBridge['createChannel'];
  listen<T>(name: string, handler: (event: { payload: T }) => void): Promise<UnlistenFn>;
  pickDirectory(): Promise<string | null>;
}

export function createDesktopBridgeFromPrimitives({
  invoke, createChannel, listen, pickDirectory,
}: DesktopPrimitives): DesktopHostBridge {
  return {
    invoke,
    createChannel,
    bootstrap: () => invoke('desktop_bootstrap'),
    openWorkspace: (path) => invoke('desktop_open_workspace', { path }),
    switchWorkspace: (instanceId) => invoke('desktop_switch_workspace', { instanceId }),
    restartWorkspace: (instanceId) => invoke('desktop_restart_workspace', { instanceId }),
    listWorkspaces: () => invoke('desktop_list_workspaces'),
    removeRecentWorkspace: (instanceId) => invoke('desktop_remove_recent_workspace', { instanceId }),
    pickWorkspaceFolder: pickDirectory,
    onSidecarStatus: (handler) =>
      listen<SidecarStatusEvent>('desktop://sidecar-status', ({ payload }) => handler(payload)),
    onRequestOpenFolder: (handler) =>
      listen<void>('desktop://request-open-folder', () => handler()),
    onRequestSwitchWorkspace: (handler) =>
      listen<{ instance_id: string }>('desktop://request-switch-workspace', ({ payload }) =>
        handler(payload.instance_id)
      ),
  };
}

export function createTauriDesktopBridge(): DesktopHostBridge {
  return createDesktopBridgeFromPrimitives({
    invoke,
    createChannel: <T>() => new Channel<T>(),
    listen,
    pickDirectory: () => open({ directory: true, multiple: false, title: 'Open Workspace Folder' }),
  });
}

const failClosedCodes = new Set([
  'desktop.team_enforced',
  'desktop.invalid_service_config',
  'desktop.local_workbench_disabled',
  'desktop.non_loopback_config',
  'desktop.discovery_invalid',
  'desktop.discovery_oversized',
  'desktop.sidecar_missing',
]);

export function isFailClosedCode(code: string): boolean {
  return failClosedCodes.has(code);
}

// The Rust bridge redacts native errors. Also cover plugin and plain JS failures.
function redact(text: string): string {
  return text.replace(/\bbearer\s+\S+/gi, 'Bearer [REDACTED]').replace(/[a-f0-9]{64}/gi, '[REDACTED]');
}

export function normalizeDesktopError(err: unknown): DesktopErrorPayload {
  if (err && typeof err === 'object') {
    const { code, message, retryable, details } = err as Partial<DesktopErrorPayload>;
    if (typeof code === 'string' && typeof message === 'string' && typeof retryable === 'boolean') {
      return {
        code: redact(code),
        message: redact(message),
        retryable,
        details: typeof details === 'string' ? redact(details) : null,
      };
    }
  }
  const message = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  return {
    code: 'desktop.unknown',
    message: redact(message || 'The desktop app could not complete this action.'),
    retryable: true,
    details: null,
  };
}

export function buildInstanceRegistry(
  recent: RecentWorkspaceDto[],
  activeInstanceId: string | null
): AgentInstanceRegistry {
  const registry = new AgentInstanceRegistry();
  const register = (id: string, label: string) => {
    registry.register({
      id,
      label,
      credentials: { baseUrl: buildTauriInstanceBaseUrl(id), bearerToken: '' },
    });
  };
  for (const workspace of recent) register(workspace.instance_id, workspace.label);
  if (activeInstanceId !== null) {
    if (!recent.some((r) => r.instance_id === activeInstanceId)) {
      register(activeInstanceId, activeInstanceId);
    }
    registry.setActive(activeInstanceId);
  }
  return registry;
}
