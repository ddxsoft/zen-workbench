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
import { usePreferencesStore } from './preferencesStore.js';

export type BuiltinInspectorTab = 'files' | 'runs' | 'skills' | 'mcp' | 'memory';

export interface EmbeddedSessionOptions {
  /** Initial binding only. Cursor changes do not restart a live subscription. */
  resume?: { sessionId: string; lastSequenceNo: number } | null;
  onSessionChange?: (sessionId: string | null) => void;
  onCursorReset?: (sessionId: string, lastSequenceNo: number) => void;
  onRuntimeEvent?: (event: WorkbenchSseEvent) => void;
  onTurnSettled?: (ctx: { sessionId: string; turnId?: string }) => void;
  onTurnAccepted?: (turnId: string) => void;
  onTurnRejected?: (turnId: string) => void;
  prepareTurn?: (prompt: string) => SubmitTurnRequest;
  canSubmit?: boolean;
  canApprove?: (card: ApprovalCard) => boolean;
}

type EmbeddedHost = () => EmbeddedSessionOptions;

const deniedSession = {
  sessionMissing: true,
  activeSession: null,
  bannerError: 'Session unavailable. Select a session to reconnect.',
};

interface SessionTurn {
  sequenceNo: number;
  turnId?: string;
  taskId?: string;
  prompt?: string;
  status?: 'COMPLETED' | 'CANCELED' | 'FAILED';
  message?: string;
}

function turnOutcome(event: WorkbenchSseEvent): SessionTurn | null {
  const sequenceNo = event.sequence_no;
  const { turn_id, task_id, display_message } = event.payload;
  const turnId = typeof turn_id === 'string' && turn_id ? turn_id : undefined;
  const taskId = typeof task_id === 'string' && task_id ? task_id : undefined;
  switch (event.event_type) {
    case 'AssistantTurnCompleted':
    case 'TurnCompleted':
      return { sequenceNo, turnId, taskId, status: 'COMPLETED' };
    case 'TurnCancelled':
      return { sequenceNo, turnId, taskId, status: 'CANCELED' };
    case 'AssistantTurnInterrupted':
    case 'AssistantTurnFailed':
      return {
        sequenceNo, turnId, taskId, status: 'FAILED',
        message: typeof display_message === 'string' ? display_message.trim() : undefined,
      };
    default:
      return null;
  }
}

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
  sessionMissing: boolean;
  snapshotRequest: number;
  transcript: TranscriptItem[];
  transcriptThrough: number;
  streamState: SessionStreamState;
  latestTurn: SessionTurn | null;

  pendingApprovals: ApprovalCard[];
  pendingInteraction: PendingInteractionResponse | null;
  shellRuns: ShellRunListResponse | null;
  programRuns: ProgramRunSummary[];
  skillCatalog: SkillCatalogEntry[];
  sessionSkills: SessionSkillStateObject | null;

  inspectorOpen: boolean;
  activeInspectorTab: string;
  settingsOpen: boolean;
  activeSettingsSection: string;
  streamAbort: AbortController | null;

  initClient: (client: WorkbenchClient, registry?: AgentInstanceRegistry, host?: EmbeddedHost) => void;
  connectWithCredentials: (creds: WorkbenchCredentials | null) => Promise<boolean>;
  handleUnauthorized: (message?: string) => void;
  reportError: (err: unknown, fallback?: string) => void;
  dismissBannerError: () => void;
  setInspectorOpen: (open: boolean) => void;
  setActiveInspectorTab: (tab: string) => void;
  openSettings: (sectionId?: string) => void;
  closeSettings: () => void;
  setActiveSettingsSection: (sectionId: string) => void;

  refreshCore: () => Promise<void>;
  selectSession: (sessionId: string, cursor?: number | 'snapshot') => Promise<void>;
  detachSession: () => void;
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
  sessionMissing: false,
  snapshotRequest: 0,
  transcript: [],
  transcriptThrough: 0,
  streamState: createInitialSessionStreamState(),
  latestTurn: null,

  pendingApprovals: [],
  pendingInteraction: null,
  shellRuns: null,
  programRuns: [],
  skillCatalog: [],
  sessionSkills: null,

  inspectorOpen: usePreferencesStore.getState().preferences.defaultInspectorOpen,
  activeInspectorTab: 'files' satisfies BuiltinInspectorTab,
  settingsOpen: false,
  activeSettingsSection: 'appearance',
  streamAbort: null,

  initClient(client, registry, host) {
    set({
      client,
      host,
      latestTurn: null,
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
    if (get().host && err instanceof WorkbenchApiError && err.status >= 500) {
      get().stopEventStream();
      set({ connected: false, authNotice: err.message });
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

  openSettings(sectionId) {
    set((state) => ({
      settingsOpen: true,
      activeSettingsSection: sectionId ?? state.activeSettingsSection,
    }));
  },

  closeSettings() {
    set({ settingsOpen: false });
  },

  setActiveSettingsSection(sectionId) {
    set({ activeSettingsSection: sectionId });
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

  detachSession() {
    const { host, sessionMissing, activeSession } = get();
    if (!host || (!sessionMissing && activeSession?.lifecycle_state !== 'INTERRUPTED')) return;
    get().stopEventStream();
    set({
      activeSessionId: null, activeSession: null, sessionMissing: false, latestTurn: null, transcriptThrough: 0,
      transcript: [], streamState: createInitialSessionStreamState(), pendingApprovals: [],
      pendingInteraction: null, programRuns: [], sseStatus: 'idle', bannerError: null, authNotice: null,
    });
    host().onSessionChange?.(null);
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
      ...(!host && get().bannerError === deniedSession.bannerError && { bannerError: null }),
      activeSessionId: sessionId,
      activeSession: null,
      latestTurn: null,
      transcriptThrough: 0,
      sessionMissing: false,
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
    if (signal.aborted || !get().connected || get().sessionMissing) return;
    if (host && !get().activeSession) {
      get().stopEventStream();
      set({ connected: false, authNotice: get().bannerError ?? 'Unable to restore session' });
      return;
    }

    // Standalone sessions replay from the beginning to reconstruct stop directives.
    // Earlier terminal events must not overwrite the current session snapshot.
    const snapshotThrough = host ? 0 : get().activeSession?.runtime_event_count ?? 0;
    void connectSessionEventStream({
      transport: client.transport,
      sessionId,
      initialSequenceNo: get().streamState.lastSequenceNo,
      signal,
      onStatusChange: (status) => {
        if (signal.aborted || status === get().sseStatus) return;
        set({ sseStatus: status });
        if (host && status === 'reconnecting') set({ connected: false, authNotice: '正在恢复会话连接…' });
        if (host && status === 'connected' && !get().connected) void get().refreshActiveSession();
      },
      onEvent: (event) => {
        if (signal.aborted || event.session_id !== sessionId) return;
        if (event.event_type === 'WatchCursorOutOfRange') {
          void get().selectSession(sessionId, 'snapshot');
          return;
        }
        const prev = get().streamState;
        const nextStream = reduceWorkbenchEvent(prev, event);
        if (nextStream === prev || (host && nextStream.lastSequenceNo <= prev.lastSequenceNo)) return;
        const outcome = turnOutcome(event);
        if (!host && event.sequence_no > 0 && event.sequence_no <= snapshotThrough) {
          const session = get().activeSession;
          const restoredFailure = outcome?.status === 'FAILED' && outcome.taskId &&
            outcome.taskId === session?.latest_task_id && session.latest_task_lifecycle_state === 'FAILED';
          // The transcript omits in-progress deltas and tool starts.
          const live = session?.latest_task_id && session.latest_task_id === event.payload.task_id &&
            ['EXECUTING', 'WAITING_TOOL', 'WAITING_APPROVAL', 'WAITING_INTERACTION'].includes(session.latest_task_lifecycle_state ?? '') &&
            ['AssistantDelta', 'TurnDelta', 'ToolCallStarted', 'ToolCallCompleted', 'ToolCallFailed'].includes(event.event_type);
          set({
            streamState: live ? nextStream : { ...nextStream, events: prev.events },
            ...(restoredFailure && { latestTurn: outcome }),
          });
          return;
        }
        set({ streamState: nextStream });
        if (event.event_type === 'TaskStateChanged' && typeof event.payload.to_state === 'string') {
          const session = get().activeSession;
          if (session) set({ activeSession: {
            ...session,
            latest_task_lifecycle_state: event.payload.to_state,
            ...(typeof event.payload.task_id === 'string' && { latest_task_id: event.payload.task_id }),
          } });
        }
        host?.().onRuntimeEvent?.(event);
        if (!host && event.event_type === 'UserPromptSubmitted') {
          const { turn_id, prompt_text } = event.payload;
          const session = get().activeSession;
          set({
            latestTurn: {
              sequenceNo: event.sequence_no,
              turnId: typeof turn_id === 'string' && turn_id ? turn_id : undefined,
              prompt: typeof prompt_text === 'string' ? prompt_text : undefined,
            },
            activeSession: session && { ...session, latest_task_lifecycle_state: 'QUEUED' },
          });
        }
        const interrupted = event.event_type === 'SessionInterrupted';
        if (outcome || interrupted) {
          if (!host) {
            const session = get().activeSession;
            if (outcome) {
              const submitted = get().latestTurn;
              const prompt = outcome.turnId && outcome.turnId === submitted?.turnId ? submitted.prompt : undefined;
              set({
                latestTurn: { ...outcome, prompt },
                activeSession: session && {
                  ...session,
                  latest_task_id: outcome.taskId ?? session.latest_task_id,
                  latest_task_lifecycle_state: outcome.status,
                },
              });
            } else if (session) {
              set({ activeSession: { ...session, lifecycle_state: 'INTERRUPTED' } });
            }
          }
          if (outcome?.status === 'COMPLETED') {
            host?.().onTurnSettled?.({ sessionId, turnId: outcome.turnId });
          }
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
        if (!host && (get().client !== client || get().host || get().streamAbort !== controller ||
            get().activeSessionId !== sessionId)) return;
        if (err.status === 401) {
          get().handleUnauthorized(err.message);
        } else if (host) {
          if (err.status === 403 || err.status === 404) get().stopEventStream();
          set({ connected: err.status === 404, sessionMissing: err.status === 404, authNotice: err.message,
            sseStatus: signal.aborted ? 'closed' : 'reconnecting' });
        } else if (err.status === 403 || err.status === 404) {
          get().stopEventStream();
          set(deniedSession);
        } else {
          set({ bannerError: `${err.code}: ${err.message}` });
        }
      },
    });
  },

  async refreshActiveSession(resetCursor = false) {
    const { client, activeSessionId: sessionId, streamAbort, host, capabilities } = get();
    if (!client || !sessionId || (!get().connected && get().sseStatus !== 'connected')) return;
    // Only a new selection can rebind a denied standalone session and its stream.
    if (!host && get().sessionMissing) return;
    const snapshotRequest = get().snapshotRequest + 1;
    set({ snapshotRequest });
    const isCurrent = () => get().streamAbort === streamAbort && get().activeSessionId === sessionId &&
      get().snapshotRequest === snapshotRequest && get().client === client && get().host === host;
    let readingSession = true;
    try {
      // Check the binding before requesting any history on a host-managed connection.
      const session = await client.getSession(sessionId);
      readingSession = false;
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
      // A terminal event can win the race with a snapshot taken while this
      // same task was executing. Never carry that outcome over to a new task.
      const outcome = get().latestTurn;
      const settled = !host && outcome?.status && outcome.taskId && outcome.taskId === session.latest_task_id;
      set({
        activeSession: settled ? { ...session, latest_task_lifecycle_state: outcome.status } : session,
        ...(host && get().sseStatus === 'connected' && { connected: true, authNotice: null }),
        transcript: transcript.items,
        transcriptThrough: cursor ?? session.runtime_event_count ?? 0,
        pendingApprovals: approvals.items,
        pendingInteraction: interaction,
        shellRuns,
        programRuns: programRuns?.items ?? [],
        sessionSkills: skills,
        ...(resetCursor && { streamState: { ...get().streamState, lastSequenceNo: cursor } }),
      });
      if (resetCursor) host?.().onCursorReset?.(sessionId, cursor);
    } catch (err) {
      if (!isCurrent()) return;
      if (!host && readingSession && err instanceof WorkbenchApiError &&
          (err.status === 403 || err.status === 404)) {
        get().stopEventStream();
        set(deniedSession);
        return;
      }
      if (host && readingSession && err instanceof WorkbenchApiError && err.status === 404) {
        get().stopEventStream();
        set({ sessionMissing: true, connected: true });
        return;
      }
      get().reportError(err, 'Failed to load session');
    }
  },
}));
