import { create } from 'zustand';
import {
  AgentInstanceRegistry,
  WorkbenchApiError,
  WorkbenchClient,
  connectSessionEventStream,
  createInitialSessionStreamState,
  reduceWorkbenchEvent,
  type ApprovalCard,
  type CapabilitiesResponse,
  type PendingInteractionResponse,
  type ProgramRunSummary,
  type ProviderModelsResponse,
  type ProviderProfilesResponse,
  type ProviderStatus,
  type SessionListItem,
  type SessionSkillStateObject,
  type SessionStreamState,
  type SessionSummary,
  type ShellRunListResponse,
  type SkillCatalogEntry,
  type TranscriptItem,
  type WorkbenchCredentials,
  type WorkbenchSseEvent,
  type SubmitTurnRequest,
} from '@zen-agent/workbench-sdk';

export type BuiltinInspectorTab = 'files' | 'runs' | 'skills' | 'mcp' | 'memory';

export interface EmbeddedSessionOptions {
  /** Initial binding only. Cursor changes do not restart a live subscription. */
  resume?: { sessionId: string; lastSequenceNo: number } | null;
  onSessionChange?: (sessionId: string | null) => void;
  onCursorReset?: (sessionId: string, lastSequenceNo: number) => void;
  onRuntimeEvent?: (event: WorkbenchSseEvent) => void;
  onTurnSettled?: (ctx: { sessionId: string; turnId?: string }) => void;
  prepareTurn?: (prompt: string) => SubmitTurnRequest;
  canSubmit?: boolean;
}

type EmbeddedHost = () => EmbeddedSessionOptions;

export interface WorkbenchStoreState {
  client: WorkbenchClient | null;
  host?: EmbeddedHost;
  registry: AgentInstanceRegistry;
  connected: boolean;
  authNotice: string | null;
  bannerError: string | null;
  sseStatus: 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'closed';

  capabilities: CapabilitiesResponse | null;
  providerStatus: ProviderStatus | null;
  providerModels: ProviderModelsResponse | null;
  providerProfiles: ProviderProfilesResponse | null;

  sessions: SessionListItem[];
  activeSessionId: string | null;
  activeSession: SessionSummary | null;
  transcript: TranscriptItem[];
  streamState: SessionStreamState;

  pendingApprovals: ApprovalCard[];
  pendingInteraction: PendingInteractionResponse | null;
  shellRuns: ShellRunListResponse | null;
  programRuns: ProgramRunSummary[];
  skillCatalog: SkillCatalogEntry[];
  sessionSkills: SessionSkillStateObject | null;

  inspectorOpen: boolean;
  activeInspectorTab: string;
  streamAbort: AbortController | null;

  initClient: (client: WorkbenchClient, registry?: AgentInstanceRegistry, host?: EmbeddedHost) => void;
  connectWithCredentials: (creds: WorkbenchCredentials | null) => Promise<boolean>;
  handleUnauthorized: (message?: string) => void;
  reportError: (err: unknown, fallback?: string) => void;
  dismissBannerError: () => void;
  setInspectorOpen: (open: boolean) => void;
  setActiveInspectorTab: (tab: string) => void;

  refreshCore: () => Promise<void>;
  selectSession: (sessionId: string, cursor?: number | 'snapshot') => Promise<void>;
  createSession: (title?: string) => Promise<SessionSummary | null>;
  refreshActiveSession: (resetCursor?: boolean) => Promise<void>;
  stopEventStream: () => void;
}

export const useWorkbenchStore = create<WorkbenchStoreState>((set, get) => ({
  client: null,
  host: undefined,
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
  transcript: [],
  streamState: createInitialSessionStreamState(),

  pendingApprovals: [],
  pendingInteraction: null,
  shellRuns: null,
  programRuns: [],
  skillCatalog: [],
  sessionSkills: null,

  inspectorOpen: true,
  activeInspectorTab: 'files' satisfies BuiltinInspectorTab,
  streamAbort: null,

  initClient(client, registry, host) {
    set({
      client,
      host,
      registry: registry ?? get().registry,
    });
  },

  handleUnauthorized(message) {
    get().stopEventStream();
    const client = get().client;
    client?.transport.setCredentials(null);
    set({
      connected: false,
      authNotice: message ?? 'Session token expired or invalidated (401). Please reconnect.',
      sseStatus: 'closed',
    });
  },

  reportError(err, fallback = 'Workbench operation failed') {
    if (err instanceof WorkbenchApiError && err.status === 401) {
      get().handleUnauthorized(err.message);
      return;
    }
    set({ bannerError: err instanceof Error ? err.message : fallback });
  },

  dismissBannerError() {
    set({ bannerError: null });
  },

  setInspectorOpen(open) {
    set({ inspectorOpen: open });
  },

  setActiveInspectorTab(tab) {
    set({ activeInspectorTab: tab, inspectorOpen: true });
  },

  stopEventStream() {
    const abort = get().streamAbort;
    if (abort) {
      abort.abort();
      set({ streamAbort: null, sseStatus: 'closed' });
    }
  },

  async connectWithCredentials(creds) {
    const { client, host } = get();
    if (!client) return false;
    if (creds) client.transport.setCredentials(creds);
    const isCurrent = () => get().client === client && get().host === host;
    try {
      const capabilities = await client.getCapabilities();
      if (!isCurrent()) return false;
      set({
        connected: true,
        capabilities,
        authNotice: null,
        bannerError: null,
      });
      if (host) {
        const { activeSessionId, streamState } = get();
        const binding = activeSessionId
          ? { sessionId: activeSessionId, lastSequenceNo: streamState.lastSequenceNo }
          : host().resume;
        if (binding) await get().selectSession(binding.sessionId, binding.lastSequenceNo);
      } else {
        await get().refreshCore();
      }
      return isCurrent() && get().connected;
    } catch (err) {
      if (!isCurrent()) return false;
      if (err instanceof WorkbenchApiError && err.status === 401) {
        get().handleUnauthorized(err.message);
      } else {
        set({
          connected: false,
          authNotice: err instanceof Error ? err.message : 'Failed to connect to workbench',
        });
      }
      return false;
    }
  },

  async refreshCore() {
    const client = get().client;
    if (!client || !get().connected) return;
    if (get().host) return get().refreshActiveSession();
    try {
      const [caps, sessionsRes, catalogRes] = await Promise.all([
        client.getCapabilities(),
        client.listSessions(50),
        client.listSkillCatalog().catch(() => null),
      ]);

      let providerStatus: ProviderStatus | null = null;
      let providerModels: ProviderModelsResponse | null = null;
      let providerProfiles: ProviderProfilesResponse | null = null;

      if (caps.features.provider_control) {
        const [st, md, pr] = await Promise.all([
          client.getProviderStatus().catch(() => null),
          client.listProviderModels().catch(() => null),
          client.listProviderProfiles().catch(() => null),
        ]);
        providerStatus = st?.status ?? null;
        providerModels = md;
        providerProfiles = pr;
      }

      if (get().client !== client || get().host) return;
      set({
        capabilities: caps,
        sessions: sessionsRes.items,
        skillCatalog: catalogRes?.items ?? [],
        providerStatus,
        providerModels,
        providerProfiles,
      });

      const currentId = get().activeSessionId;
      const firstId = sessionsRes.items[0]?.session_id ?? null;
      if (!currentId && firstId) {
        await get().selectSession(firstId);
      } else if (currentId && !get().streamAbort) {
        // Unlocking after a 401 restores the snapshot and the stopped stream.
        await get().selectSession(currentId, get().streamState.lastSequenceNo);
      } else if (currentId) {
        await get().refreshActiveSession();
      }
    } catch (err) {
      if (get().client !== client || get().host) return;
      if (err instanceof WorkbenchApiError && err.status === 401) {
        get().handleUnauthorized(err.message);
      } else {
        set({ bannerError: err instanceof Error ? err.message : 'Refresh failed' });
      }
    }
  },

  async createSession(title) {
    const { client, host } = get();
    if (!client || host?.().canSubmit === false) return null;
    const isCurrent = () => get().client === client && get().host === host && get().connected;
    try {
      const created = await client.createSession(title ? { title } : {});
      if (!isCurrent()) return null;
      if (!host) await get().refreshCore();
      await get().selectSession(created.session_id);
      if (!isCurrent() || get().activeSession?.session_id !== created.session_id) return null;
      host?.().onSessionChange?.(created.session_id);
      return created;
    } catch (err) {
      if (isCurrent()) get().reportError(err, 'Failed to create session');
      return null;
    }
  },

  async selectSession(sessionId, cursor = 0) {
    get().stopEventStream();
    const { client, host } = get();
    if (!client || !get().connected) return;

    // Own the snapshot and the subsequent stream with the same subscription.
    const controller = new AbortController();
    const { signal } = controller;
    set({
      streamAbort: controller,
      activeSessionId: sessionId,
      activeSession: null,
      streamState: {
        ...createInitialSessionStreamState(),
        lastSequenceNo: cursor === 'snapshot' ? 0 : cursor,
      },
      transcript: [],
      pendingApprovals: [],
      pendingInteraction: null,
      shellRuns: null,
      programRuns: [],
      sessionSkills: null,
    });
    await get().refreshActiveSession(cursor === 'snapshot');
    if (signal.aborted || !get().connected) return;
    if (host && !get().activeSession) {
      get().stopEventStream();
      set({ connected: false, authNotice: get().bannerError ?? 'Unable to restore session' });
      return;
    }

    void connectSessionEventStream({
      transport: client.transport,
      sessionId,
      initialSequenceNo: get().streamState.lastSequenceNo,
      signal,
      onStatusChange: (status) => {
        if (!signal.aborted) set({ sseStatus: status });
      },
      onEvent: (event) => {
        if (signal.aborted || event.session_id !== sessionId) return;
        if (host && event.event_type === 'WatchCursorOutOfRange') {
          void get().selectSession(sessionId, 'snapshot');
          return;
        }
        const prev = get().streamState;
        const nextStream = reduceWorkbenchEvent(prev, event);
        if (nextStream === prev || (host && nextStream.lastSequenceNo <= prev.lastSequenceNo)) return;
        set({ streamState: nextStream });
        host?.().onRuntimeEvent?.(event);
        if (event.event_type === 'AssistantTurnCompleted' || event.event_type === 'TurnCompleted') {
          const turnId = event.payload.turn_id;
          host?.().onTurnSettled?.({ sessionId, turnId: typeof turnId === 'string' ? turnId : undefined });
          void get().refreshActiveSession().then(() => {
            if (signal.aborted) return;
            const cur = get().streamState;
            const events = cur.events.filter((item) => item.sequence_no > event.sequence_no);
            set({ streamState: { ...cur, events } });
          });
        } else if (
          event.event_type === 'ApprovalRequired' ||
          event.event_type === 'ApprovalRequested' ||
          event.event_type === 'ApprovalResolved' ||
          (event.event_type === 'TaskStateChanged' &&
            (event.payload.from_state === 'WAITING_INTERACTION' ||
             event.payload.to_state === 'WAITING_INTERACTION')) ||
          event.event_type === 'InteractionRequested' ||
          event.event_type === 'InteractionResolved' ||
          event.event_type === 'program.run.finished' ||
          event.event_type === 'shell.run.finished'
        ) {
          void get().refreshActiveSession();
        }
      },
      onError: (err) => {
        if (signal.aborted) return;
        if (err.status === 401) {
          get().handleUnauthorized(err.message);
        } else if (host && (err.status === 403 || err.status === 404)) {
          get().stopEventStream();
          set({ connected: false, authNotice: err.message });
        } else {
          set({ bannerError: `${err.code}: ${err.message}` });
        }
      },
    });
  },

  async refreshActiveSession(resetCursor = false) {
    const { client, activeSessionId: sessionId, streamAbort, host, capabilities } = get();
    if (!client || !sessionId || !get().connected) return;
    const isCurrent = () => get().streamAbort === streamAbort && get().activeSessionId === sessionId;
    try {
      // Check the binding before requesting any history on a host-managed connection.
      const session = await client.getSession(sessionId);
      if (!isCurrent()) return;
      if (host && (session.session_id !== sessionId || !session.workspace_id ||
          session.workspace_id !== capabilities?.workspace_id)) {
        throw new Error('Session does not belong to this workspace');
      }
      const [transcript, approvals, interaction, shellRuns, programRuns, skills] =
        await Promise.all([
          client.getSessionTranscript(sessionId, 200),
          client.listSessionApprovals(sessionId, 'pending'),
          client.getPendingInteraction(sessionId).catch(() => null),
          host ? null : client.listShellRuns(sessionId).catch(() => null),
          client.listProgramRuns({ session_id: sessionId, limit: 50 }).catch(() => null),
          host ? null : client.listSessionSkills(sessionId).catch(() => null),
        ]);
      if (!isCurrent()) return;
      if (host && (transcript.session_id !== sessionId ||
          approvals.items.some((card) => card.session_id !== sessionId) ||
          programRuns?.items.some((run) => run.session_id !== sessionId) ||
          (interaction?.session_id && interaction.session_id !== sessionId))) {
        throw new Error('Session snapshot does not match the active session');
      }
      const cursor = transcript.latest_sequence_no;
      if (resetCursor && (!Number.isSafeInteger(cursor) || cursor < 0)) {
        throw new Error('Invalid transcript cursor');
      }
      set({
        activeSession: session,
        transcript: transcript.items,
        pendingApprovals: approvals.items,
        pendingInteraction: interaction,
        shellRuns,
        programRuns: programRuns?.items ?? [],
        sessionSkills: skills,
        ...(resetCursor && { streamState: { ...get().streamState, lastSequenceNo: cursor } }),
      });
      if (resetCursor) host?.().onCursorReset?.(sessionId, cursor);
    } catch (err) {
      if (isCurrent()) get().reportError(err, 'Failed to load session');
    }
  },
}));
