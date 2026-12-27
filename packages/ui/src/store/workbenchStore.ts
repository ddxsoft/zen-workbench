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
} from '@zen-agent/workbench-sdk';

export type BuiltinInspectorTab = 'files' | 'runs' | 'skills' | 'mcp' | 'memory';

export interface WorkbenchStoreState {
  client: WorkbenchClient | null;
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

  initClient: (client: WorkbenchClient, registry?: AgentInstanceRegistry) => void;
  connectWithCredentials: (creds: WorkbenchCredentials) => Promise<boolean>;
  handleUnauthorized: (message?: string) => void;
  reportError: (err: unknown, fallback?: string) => void;
  dismissBannerError: () => void;
  setInspectorOpen: (open: boolean) => void;
  setActiveInspectorTab: (tab: string) => void;

  refreshCore: () => Promise<void>;
  selectSession: (sessionId: string) => Promise<void>;
  createSession: (title?: string) => Promise<SessionSummary | null>;
  refreshActiveSession: () => Promise<void>;
  stopEventStream: () => void;
}

export const useWorkbenchStore = create<WorkbenchStoreState>((set, get) => ({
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

  initClient(client, registry) {
    set({
      client,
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
    const client = get().client;
    if (!client) return false;
    client.transport.setCredentials(creds);
    try {
      const capabilities = await client.getCapabilities();
      set({
        connected: true,
        capabilities,
        authNotice: null,
        bannerError: null,
      });
      await get().refreshCore();
      return true;
    } catch (err) {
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
      } else if (currentId) {
        await get().refreshActiveSession();
      }
    } catch (err) {
      if (err instanceof WorkbenchApiError && err.status === 401) {
        get().handleUnauthorized(err.message);
      } else {
        set({ bannerError: err instanceof Error ? err.message : 'Refresh failed' });
      }
    }
  },

  async createSession(title) {
    const client = get().client;
    if (!client) return null;
    try {
      const created = await client.createSession(title ? { title } : {});
      await get().refreshCore();
      await get().selectSession(created.session_id);
      return created;
    } catch (err) {
      get().reportError(err, 'Failed to create session');
      return null;
    }
  },

  async selectSession(sessionId) {
    get().stopEventStream();
    set({
      activeSessionId: sessionId,
      streamState: createInitialSessionStreamState(),
      transcript: [],
      pendingApprovals: [],
      pendingInteraction: null,
      shellRuns: null,
      programRuns: [],
      sessionSkills: null,
    });
    await get().refreshActiveSession();

    const client = get().client;
    if (!client || !get().connected || get().activeSessionId !== sessionId) return;

    get().stopEventStream();
    const controller = new AbortController();
    set({ streamAbort: controller });
    void connectSessionEventStream({
      transport: client.transport,
      sessionId,
      initialSequenceNo: get().streamState.lastSequenceNo,
      signal: controller.signal,
      onStatusChange: (status) => {
        if (get().activeSessionId === sessionId) {
          set({ sseStatus: status });
        }
      },
      onEvent: (event) => {
        if (get().activeSessionId !== sessionId) return;
        const nextStream = reduceWorkbenchEvent(get().streamState, event);
        set({ streamState: nextStream });
        if (event.event_type === 'TurnCompleted') {
          void get()
            .refreshActiveSession()
            .then(() => {
              if (get().activeSessionId !== sessionId) return;
              const cur = get().streamState;
              set({ streamState: { ...cur, events: [] } });
            });
        } else if (
          event.event_type === 'ApprovalRequested' ||
          event.event_type === 'ApprovalResolved' ||
          event.event_type === 'InteractionRequested' ||
          event.event_type === 'InteractionResolved' ||
          event.event_type === 'program.run.finished' ||
          event.event_type === 'shell.run.finished'
        ) {
          void get().refreshActiveSession();
        }
      },
      onError: (err) => {
        if (err.status === 401) {
          get().handleUnauthorized(err.message);
        } else {
          set({ bannerError: `${err.code}: ${err.message}` });
        }
      },
    });
  },

  async refreshActiveSession() {
    const client = get().client;
    const sessionId = get().activeSessionId;
    if (!client || !sessionId || !get().connected) return;
    try {
      const [session, transcript, approvals, interaction, shellRuns, programRuns, skills] =
        await Promise.all([
          client.getSession(sessionId),
          client.getSessionTranscript(sessionId, 200),
          client.listSessionApprovals(sessionId, 'pending'),
          client.getPendingInteraction(sessionId).catch(() => null),
          client.listShellRuns(sessionId).catch(() => null),
          client.listProgramRuns({ session_id: sessionId, limit: 50 }).catch(() => null),
          client.listSessionSkills(sessionId).catch(() => null),
        ]);

      set({
        activeSession: session,
        transcript: transcript.items,
        pendingApprovals: approvals.items,
        pendingInteraction: interaction,
        shellRuns,
        programRuns: programRuns?.items ?? [],
        sessionSkills: skills,
      });
    } catch (err) {
      if (err instanceof WorkbenchApiError && err.status === 401) {
        get().handleUnauthorized(err.message);
      } else {
        set({ bannerError: err instanceof Error ? err.message : 'Failed to load session' });
      }
    }
  },
}));
