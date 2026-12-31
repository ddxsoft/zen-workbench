import { useEffect, useMemo, useState } from 'react';
import {
  AgentInstanceRegistry,
  buildTauriInstanceBaseUrl,
  createInitialSessionStreamState,
  TauriIpcTransport,
  WorkbenchClient,
} from '@zen-agent/workbench-sdk';
import {
  applyDocumentPreferences,
  subscribeSystemTheme,
  usePreferencesStore,
  useWorkbenchStore,
  ZenWorkbenchApp,
} from '@zen-agent/workbench-ui';
import {
  buildInstanceRegistry,
  normalizeDesktopError,
  type DesktopErrorPayload,
  type DesktopHostBridge,
  type RecentWorkspaceDto,
  type SidecarStatusEvent,
  type UnlistenFn,
  type WorkspaceReadyPayload,
} from './desktop/bridge.js';
import { DesktopErrorView } from './desktop/DesktopErrorView.js';
import { DesktopLoadingView } from './desktop/DesktopLoadingView.js';
import { createDesktopWorkspacePlugin } from './desktop/workspacePlugin.js';

type Request =
  | { kind: 'bootstrap' }
  | { kind: 'open'; path: string }
  | { kind: 'switch' | 'restart'; instanceId: string };

type ListenerIssue = { message: string; retry: () => void };
type Subscribe = () => Promise<UnlistenFn>;

type ReadyView = {
  phase: 'ready';
  epoch: number;
  workspace: WorkspaceReadyPayload;
  client: WorkbenchClient;
  mountRegistry: AgentInstanceRegistry;
};

type View =
  | { phase: 'bootstrapping' }
  | { phase: 'switching'; label: string; path?: string }
  | ReadyView
  | {
      phase: 'error';
      error: DesktopErrorPayload;
      workspace?: RecentWorkspaceDto | WorkspaceReadyPayload;
      recent: RecentWorkspaceDto[];
      retry: Request;
    };

const disconnected: DesktopErrorPayload = {
  code: 'desktop.unauthenticated',
  message: 'The workspace engine no longer accepts this connection.',
  retryable: true,
};

function resetWorkbenchStore() {
  useWorkbenchStore.getState().stopEventStream();
  useWorkbenchStore.setState({
    client: null,
    registry: new AgentInstanceRegistry(),
    connected: false,
    authNotice: null,
    bannerError: null,
    sseStatus: 'idle',
    capabilities: null,
    providerStatus: null,
    providerModels: null,
    providerProfiles: null,
    sessions: [],
    activeSessionId: null,
    activeSession: null,
    latestTurn: null,
    transcriptThrough: 0,
    transcript: [],
    streamState: createInitialSessionStreamState(),
    pendingApprovals: [],
    pendingInteraction: null,
    shellRuns: null,
    programRuns: [],
    skillCatalog: [],
    sessionSkills: null,
  });
}

async function resolveWorkspace(bridge: DesktopHostBridge, request: Request) {
  switch (request.kind) {
    case 'bootstrap': return (await bridge.bootstrap()).active_workspace;
    case 'open': return bridge.openWorkspace(request.path);
    case 'switch': return bridge.switchWorkspace(request.instanceId);
    case 'restart': return bridge.restartWorkspace(request.instanceId);
  }
}

// Native events, header actions and async completions all share this one
// epoch. Retire the old transport synchronously, before yielding to IPC.
function createSession(bridge: DesktopHostBridge, publish: (view: View) => void) {
  let epoch = 0;
  let transport: TauriIpcTransport | null = null;
  let recent: RecentWorkspaceDto[] = [];
  let workspace: WorkspaceReadyPayload | undefined;
  let view: View = { phase: 'bootstrapping' };

  function show(next: View) {
    view = next;
    publish(next);
  }

  function retireCurrentTransport() {
    transport?.markSuperseded();
    transport = null;
    workspace = undefined;
    resetWorkbenchStore();
  }

  function fail(
    cause: unknown,
    retry: Request,
    failed?: RecentWorkspaceDto | WorkspaceReadyPayload
  ) {
    const failedEpoch = ++epoch;
    retireCurrentTransport();
    const error = normalizeDesktopError(cause);
    show({ phase: 'error', error, retry, workspace: failed, recent });
    if (recent.length === 0) {
      // A policy failure during bootstrap has no ready payload. The recent
      // list is still available and must not obscure the original error.
      void bridge.listWorkspaces().then((list) => {
        if (failedEpoch !== epoch || view.phase !== 'error') return;
        recent = list.recent_workspaces;
        show({ ...view, recent });
      }).catch(() => {});
    }
  }

  function failConnection(cause: DesktopErrorPayload) {
    if (!workspace) return;
    fail(cause, { kind: 'restart', instanceId: workspace.instance_id }, workspace);
  }

  // The native active slot, persisted last folder and IPC reply can each
  // arrive in a different order. Reconcile only overlapping operations,
  // once all native mutations have settled and the latest UI is connected.
  let pending = 0;
  let syncing = false;
  let needsSync = false;
  let mountedEpoch = 0;

  async function mutate<T>(operation: () => Promise<T>): Promise<T> {
    if (pending || syncing) needsSync = true;
    pending++;
    try {
      return await operation();
    } finally {
      pending--;
      void syncIfNeeded();
    }
  }

  async function syncIfNeeded() {
    if (!needsSync || syncing || pending || mountedEpoch !== epoch || !workspace) return;
    syncing = true;
    needsSync = false;
    const turn = epoch;
    const desired = workspace.instance_id;
    try {
      const list = await bridge.listWorkspaces();
      if (turn !== epoch || needsSync) return;
      if (list.active_instance_id !== desired || list.recent_workspaces[0]?.instance_id !== desired) {
        const restored = await bridge.switchWorkspace(desired);
        if (turn === epoch && !needsSync) updateRecents(restored);
      } else {
        updateRecents({ ...workspace, recent_workspaces: list.recent_workspaces, sidecar_summary: list.sidecar_summary });
      }
    } catch (err) {
      if (turn === epoch) {
        useWorkbenchStore.setState({
          bannerError: 'Could not sync the active workspace. ' + normalizeDesktopError(err).message,
        });
      }
    } finally {
      syncing = false;
      if (needsSync) void syncIfNeeded();
    }
  }

  async function activatePayload(turn: number, ready: WorkspaceReadyPayload) {
    if (turn !== epoch) return;
    workspace = ready;
    recent = ready.recent_workspaces;
    const id = ready.instance_id;
    const next = new TauriIpcTransport({
      invoke: bridge.invoke,
      createChannel: bridge.createChannel,
      onInstanceChange: (previous, instanceId) => {
        // Initial preconnect sets the transport's credentials for the first time.
        if (turn === epoch && previous && instanceId && instanceId !== id) {
          void select(instanceId);
        }
      },
      onUnauthorized: () => {
        if (turn === epoch) failConnection(disconnected);
      },
    });
    transport = next;
    const client = new WorkbenchClient(next);
    const mountRegistry = buildInstanceRegistry(recent, id);
    useWorkbenchStore.getState().initClient(client, mountRegistry);
    const ok = await useWorkbenchStore.getState().connectWithCredentials({
      baseUrl: buildTauriInstanceBaseUrl(id), bearerToken: '',
    });
    if (turn !== epoch) {
      next.markSuperseded();
      return;
    }
    const state = useWorkbenchStore.getState();
    if (!ok || !state.connected) {
      failConnection({
        code: 'desktop.unavailable', retryable: true,
        message: state.authNotice || 'Could not connect to the workspace engine.',
      });
      return;
    }
    show({ phase: 'ready', epoch: turn, workspace, client, mountRegistry });
  }

  async function run(request: Request) {
    const turn = ++epoch;
    retireCurrentTransport();
    const target = 'instanceId' in request
      ? recent.find((item) => item.instance_id === request.instanceId)
      : undefined;
    if (request.kind === 'bootstrap') {
      show({ phase: 'bootstrapping' });
    } else {
      const path = request.kind === 'open' ? request.path : target?.path;
      const label = target?.label || path?.split(/[\\/]/).filter(Boolean).at(-1) || 'workspace';
      show({ phase: 'switching', label, path });
    }
    try {
      const payload = await mutate(() => resolveWorkspace(bridge, request));
      await activatePayload(turn, payload);
    } catch (err) {
      if (turn === epoch) fail(err, request, target);
    }
  }

  function select(instanceId: string) {
    return run({ kind: 'switch', instanceId });
  }

  async function openFolder() {
    const turn = epoch;
    try {
      const path = await bridge.pickWorkspaceFolder();
      if (path && turn === epoch) await run({ kind: 'open', path });
    } catch (err) {
      if (turn === epoch) fail(err, { kind: 'bootstrap' });
    }
  }

  async function removeRecent(instanceId: string) {
    const turn = epoch;
    await mutate(() => bridge.removeRecentWorkspace(instanceId));
    if (turn !== epoch || view.phase !== 'ready') return;
    updateRecents({
      ...view.workspace,
      recent_workspaces: recent.filter((r) => r.instance_id !== instanceId),
    });
  }

  function updateRecents(ready: WorkspaceReadyPayload) {
    if (view.phase !== 'ready' || ready.instance_id !== view.workspace.instance_id) return;
    workspace = ready;
    recent = ready.recent_workspaces;
    // The shared app's effect stops SSE when its registry prop changes.
    // Replace only the store value observed by the header.
    useWorkbenchStore.setState({ registry: buildInstanceRegistry(recent, workspace.instance_id) });
    show({ ...view, workspace });
  }

  let activeStatusRevision = 0;

  async function checkActiveEngine(exit?: SidecarStatusEvent) {
    if (!workspace) return;
    const turn = epoch;
    const revision = activeStatusRevision;
    const id = workspace.instance_id;
    const snapshot = await bridge.listWorkspaces().catch(() => null);
    if (turn !== epoch || revision !== activeStatusRevision) return;
    const current = snapshot?.recent_workspaces.find((r) => r.instance_id === id);
    // A restart reuses its ID, so a healthy snapshot beats a delayed exit.
    // When recovering a listener, only a confirmed stop warrants disconnect.
    if (current ? current.mode !== 'stopped' : !exit) return;
    failConnection({
      code: 'desktop.sidecar_exited', retryable: true,
      message: 'The engine is no longer running.',
      details: exit?.message,
    });
  }

  function onStatus(event: SidecarStatusEvent) {
    if (!workspace) return;
    const active = workspace.instance_id === event.instance_id;
    if (active) activeStatusRevision++;
    if (active && (event.status === 'crashed' || event.status === 'stopped')) {
      void checkActiveEngine(event);
      return;
    }
    recent = recent.map((r) => r.instance_id === event.instance_id ? { ...r, mode: event.mode } : r);
    workspace = {
      ...workspace, sidecar_summary: event.sidecar_summary, recent_workspaces: recent,
      mode: active ? event.mode : workspace.mode,
    };
    if (view.phase === 'ready') show({ ...view, workspace });
  }

  function start(report: (issue: ListenerIssue | null) => void) {
    let disposed = false;
    const stops: UnlistenFn[] = [];
    const failed = new Set<Subscribe>();
    async function unsubscribe(stop: UnlistenFn) {
      try {
        await stop();
      } catch {
        // The webview can already be gone. Disposed handlers ignore late events.
      }
    }
    function retry() {
      if (disposed) return;
      report(null);
      const missing = [...failed];
      failed.clear();
      for (const register of missing) void subscribe(register);
    }
    async function subscribe(register: Subscribe) {
      try {
        const stop = await register();
        if (disposed) void unsubscribe(stop);
        else stops.push(stop);
      } catch (err) {
        if (disposed) return;
        failed.add(register);
        report({ message: normalizeDesktopError(err).message, retry });
      }
    }
    // StrictMode replays setup/cleanup synchronously. Start IPC only for the
    // surviving mount, and dispose listeners that finish registering late.
    queueMicrotask(() => {
      if (disposed) return;
      report(null);
      void subscribe(async () => {
        const stop = await bridge.onSidecarStatus((event) => { if (!disposed) onStatus(event); });
        // Native events during a late or retried registration are not replayed.
        if (!disposed && workspace) void checkActiveEngine();
        return stop;
      });
      void subscribe(() => bridge.onRequestOpenFolder(() => { if (!disposed) void openFolder(); }));
      void subscribe(() => bridge.onRequestSwitchWorkspace((id) => { if (!disposed) void select(id); }));
      void run({ kind: 'bootstrap' });
    });
    return () => {
      disposed = true;
      ++epoch;
      retireCurrentTransport();
      for (const stop of stops) void unsubscribe(stop);
    };
  }

  return {
    start, run, select, openFolder, removeRecent,
    mounted(turn: number) {
      // Wait until ZenWorkbenchApp has installed its initial registry. A
      // faster list reply would otherwise be overwritten by initClient.
      if (turn !== epoch) return;
      mountedEpoch = turn;
      void syncIfNeeded();
    },
    disconnect(turn: number) {
      if (turn === epoch) failConnection(disconnected);
    },
  };
}

type Session = ReturnType<typeof createSession>;

function ReadyWorkbench({ view, session }: { view: ReadyView; session: Session }) {
  const { workspace, client, mountRegistry } = view;
  const plugin = createDesktopWorkspacePlugin({
    workspace,
    onOpenFolder: session.openFolder,
    onRestartWorkspace: () => void session.run({ kind: 'restart', instanceId: workspace.instance_id }),
    onRemoveRecent: session.removeRecent,
  });

  useEffect(() => {
    session.mounted(view.epoch);
    // The shared component cleans up the preconnected stream when StrictMode
    // replays effects. Restore only a missing stream belonging to this client.
    const state = useWorkbenchStore.getState();
    if (state.client === client && state.connected && state.activeSessionId && !state.streamAbort) {
      void state.selectSession(state.activeSessionId);
    }
  }, [client, session, view.epoch]);

  return (
    <ZenWorkbenchApp
      key={`${workspace.instance_id}:${view.epoch}`}
      client={client}
      registry={mountRegistry}
      plugins={[plugin]}
    />
  );
}

export function DesktopApp({ bridge }: { bridge: DesktopHostBridge }) {
  const [view, setView] = useState<View>({ phase: 'bootstrapping' });
  const [listenerIssue, setListenerIssue] = useState<ListenerIssue | null>(null);
  const session = useMemo(() => createSession(bridge, setView), [bridge]);
  const connected = useWorkbenchStore((s) => s.connected);
  const preferences = usePreferencesStore((s) => s.preferences);
  const resolvedTheme = usePreferencesStore((s) => s.resolvedTheme);
  const syncSystemTheme = usePreferencesStore((s) => s.syncSystemTheme);

  useEffect(() => {
    applyDocumentPreferences(preferences, resolvedTheme);
  }, [preferences, resolvedTheme]);

  useEffect(() => subscribeSystemTheme(syncSystemTheme), [syncSystemTheme]);

  useEffect(() => session.start(setListenerIssue), [session]);
  useEffect(() => {
    if (view.phase === 'ready' && !connected) session.disconnect(view.epoch);
  }, [view, connected, session]);

  if (view.phase === 'bootstrapping') return <DesktopLoadingView />;
  if (view.phase === 'switching') return <DesktopLoadingView label={view.label} path={view.path} />;
  if (view.phase === 'ready' && connected) {
    return (
      <>
        <ReadyWorkbench key={view.epoch} view={view} session={session} />
        {listenerIssue && (
          <div role="alert" className="fixed top-14 right-4 z-40 max-w-sm rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-950 shadow-sm dark:border-amber-800 dark:bg-amber-950/90 dark:text-amber-100">
            <p className="[overflow-wrap:anywhere]">{listenerIssue.message}</p>
            <button type="button" className="mt-2 font-medium underline" onClick={listenerIssue.retry}>
              Retry desktop events
            </button>
          </div>
        )}
      </>
    );
  }

  // Gate the shared unlock view in render, including the frame before the
  // disconnection effect records a failure.
  const retry: Request = view.phase === 'error'
    ? view.retry
    : { kind: 'restart', instanceId: view.workspace.instance_id };
  const retryLabel = retry.kind !== 'restart'
    ? 'Retry'
    : view.workspace?.mode === 'attached_external' ? 'Reconnect' : 'Restart Engine';
  return (
    <DesktopErrorView
      error={view.phase === 'error' ? view.error : disconnected}
      workspace={view.workspace}
      recentWorkspaces={view.phase === 'error' ? view.recent : view.workspace.recent_workspaces}
      retryLabel={retryLabel}
      onRetry={() => void session.run(retry)}
      onSelectWorkspace={session.select}
      onOpenFolder={session.openFolder}
    />
  );
}
