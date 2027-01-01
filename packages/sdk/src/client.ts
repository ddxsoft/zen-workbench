import type { WorkbenchTransport } from './transport/types.js';
import type {
  ApprovalCard,
  ApprovalListResponse,
  CancelTurnRequest,
  CapabilitiesResponse,
  ConfirmSkillRequest,
  CreateSessionRequest,
  DeleteProviderProfileResponse,
  FileContentResponse,
  FileListResponse,
  FileSearchResponse,
  McpGrantListResponse,
  McpRevokeServerGrantsResponse,
  McpRevokeToolGrantResponse,
  McpServerCheckResponse,
  McpServerConfigDeleteResponse,
  McpServerConfigResponse,
  McpServerConfigUpsertRequest,
  McpServerListResponse,
  MemoryItemResponse,
  MemoryListResponse,
  OpsMetricsQuery,
  OpsMetricsResponse,
  OutputArtifactReadParams,
  OutputArtifactResponse,
  PendingInteractionResponse,
  PlanModeRequest,
  PrepareSkillRequest,
  ProgramRunListResponse,
  ProviderModelsResponse,
  ProviderProfilesResponse,
  ProviderProfileTestResponse,
  ProviderStatusResponse,
  RecallMemoriesRequest,
  RecallMemoriesResponse,
  RememberMemoryRequest,
  RememberedApprovalListResponse,
  ResolveInteractionRequest,
  RespondApprovalRequest,
  RespondApprovalResponse,
  SessionContext,
  SessionListResponse,
  SessionSkillMutationResponse,
  SessionSkillStateResponse,
  SessionSummary,
  SetSkillStageRequest,
  ShellRunListResponse,
  SkillCatalogResponse,
  SkillsConfigResponse,
  SubmitTurnRequest,
  SubmitTurnResponse,
  SwitchModelRequest,
  SwitchModelResponse,
  SwitchProviderProfileRequest,
  SwitchProviderProfileResponse,
  TestWebSearchConfigRequest,
  TestZenKbConfigRequest,
  TranscriptResponse,
  UpdateSkillsConfigRequest,
  UpdateWebSearchConfigRequest,
  UpdateZenKbConfigRequest,
  UpsertProviderProfileRequest,
  UpsertProviderProfileResponse,
  WebSearchConfigResponse,
  WebSearchTestResponse,
  ZenKbCollectionsResponse,
  ZenKbConfigResponse,
  ZenKbTestResponse,
} from './types/index.js';

function withQuery(path: string, params: Record<string, string | number | boolean | undefined | null>): string {
  const qs = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') {
      qs.set(key, String(value));
    }
  }
  const encoded = qs.toString();
  return encoded ? `${path}?${encoded}` : path;
}

const enc = (value: string): string => encodeURIComponent(value);

/**
 * Typed client covering all 55 distinct paths / 63 operations of `zen.workbench/v1`.
 */
export class WorkbenchClient {
  readonly transport: WorkbenchTransport;

  constructor(transport: WorkbenchTransport) {
    this.transport = transport;
  }

  // --- Capabilities & Sessions (10 ops; SSE is opened via transport.openEventStream) ---

  getCapabilities(): Promise<CapabilitiesResponse> {
    return this.transport.fetchJson('/capabilities');
  }

  listSessions(limit?: number): Promise<SessionListResponse> {
    return this.transport.fetchJson(withQuery('/sessions', { limit }));
  }

  createSession(body: CreateSessionRequest = {}): Promise<SessionSummary> {
    return this.transport.fetchJson('/sessions', { method: 'POST', body });
  }

  getSession(sessionId: string): Promise<SessionSummary> {
    return this.transport.fetchJson(`/sessions/${enc(sessionId)}`);
  }

  getSessionContext(sessionId: string, signal?: AbortSignal): Promise<SessionContext> {
    return this.transport.fetchJson(`/sessions/${enc(sessionId)}/context`, { signal });
  }

  getSessionTranscript(sessionId: string, limit?: number): Promise<TranscriptResponse> {
    return this.transport.fetchJson(withQuery(`/sessions/${enc(sessionId)}/transcript`, { limit }));
  }

  submitTurn(sessionId: string, body: SubmitTurnRequest): Promise<SubmitTurnResponse> {
    return this.transport.fetchJson(`/sessions/${enc(sessionId)}/turns`, {
      method: 'POST',
      body,
    });
  }

  cancelTurn(
    sessionId: string,
    turnId: string,
    body?: CancelTurnRequest
  ): Promise<Record<string, unknown>> {
    return this.transport.fetchJson(`/sessions/${enc(sessionId)}/turns/${enc(turnId)}/cancel`, {
      method: 'POST',
      body: body ?? {},
    });
  }

  interruptSession(sessionId: string): Promise<Record<string, unknown>> {
    return this.transport.fetchJson(`/sessions/${enc(sessionId)}/interrupt`, {
      method: 'POST',
      body: {},
    });
  }

  setPlanMode(sessionId: string, body: PlanModeRequest): Promise<Record<string, unknown>> {
    return this.transport.fetchJson(`/sessions/${enc(sessionId)}/plan-mode`, {
      method: 'PUT',
      body,
    });
  }

  // --- Approvals & Interactions (7 ops) ---

  listSessionApprovals(
    sessionId: string,
    state?: 'pending' | 'all'
  ): Promise<ApprovalListResponse> {
    return this.transport.fetchJson(withQuery(`/sessions/${enc(sessionId)}/approvals`, { state }));
  }

  getApproval(approvalId: string): Promise<ApprovalCard> {
    return this.transport.fetchJson(`/approvals/${enc(approvalId)}`);
  }

  listRememberedApprovals(): Promise<RememberedApprovalListResponse> {
    return this.transport.fetchJson('/approvals/remembered');
  }

  revokeRememberedApproval(id: string): Promise<Record<string, unknown>> {
    return this.transport.fetchJson(`/approvals/remembered/${enc(id)}`, { method: 'DELETE' });
  }

  respondApproval(
    approvalId: string,
    body: RespondApprovalRequest
  ): Promise<RespondApprovalResponse> {
    return this.transport.fetchJson(`/approvals/${enc(approvalId)}/respond`, {
      method: 'POST',
      body,
    });
  }

  getPendingInteraction(sessionId: string): Promise<PendingInteractionResponse> {
    return this.transport.fetchJson(`/sessions/${enc(sessionId)}/interaction`);
  }

  resolveInteraction(
    sessionId: string,
    interactionId: string,
    body: ResolveInteractionRequest
  ): Promise<Record<string, unknown>> {
    return this.transport.fetchJson(
      `/sessions/${enc(sessionId)}/interaction/${enc(interactionId)}/resolve`,
      { method: 'POST', body }
    );
  }

  // --- Skills & Stages (6 ops) ---

  listSkillCatalog(params?: {
    refresh?: boolean;
    workspace_id?: string;
  }): Promise<SkillCatalogResponse> {
    return this.transport.fetchJson(withQuery('/skills/catalog', params ?? {}));
  }

  listSessionSkills(sessionId: string, refresh?: boolean): Promise<SessionSkillStateResponse> {
    return this.transport.fetchJson(withQuery(`/sessions/${enc(sessionId)}/skills`, { refresh }));
  }

  prepareSessionSkill(
    sessionId: string,
    body: PrepareSkillRequest
  ): Promise<Record<string, unknown>> {
    return this.transport.fetchJson(`/sessions/${enc(sessionId)}/skills/prepare`, {
      method: 'POST',
      body,
    });
  }

  confirmSessionSkill(
    sessionId: string,
    body: ConfirmSkillRequest
  ): Promise<SessionSkillMutationResponse> {
    return this.transport.fetchJson(`/sessions/${enc(sessionId)}/skills/confirm`, {
      method: 'POST',
      body,
    });
  }

  setSessionSkillStage(
    sessionId: string,
    body: SetSkillStageRequest
  ): Promise<SessionSkillMutationResponse> {
    return this.transport.fetchJson(`/sessions/${enc(sessionId)}/skills/stage`, {
      method: 'PUT',
      body,
    });
  }

  detachSessionSkill(
    sessionId: string,
    skillName: string,
    expectedRevision: number
  ): Promise<SessionSkillMutationResponse> {
    return this.transport.fetchJson(
      withQuery(`/sessions/${enc(sessionId)}/skills/${enc(skillName)}`, {
        expected_revision: expectedRevision,
      }),
      { method: 'DELETE' }
    );
  }

  // --- MCP (8 ops) ---

  listMcpServers(): Promise<McpServerListResponse> {
    return this.transport.fetchJson('/mcp/servers');
  }

  getMcpServerConfig(serverId: string): Promise<McpServerConfigResponse> {
    return this.transport.fetchJson(`/mcp/servers/${enc(serverId)}/config`);
  }

  upsertMcpServerConfig(
    serverId: string,
    body: McpServerConfigUpsertRequest
  ): Promise<McpServerConfigResponse> {
    return this.transport.fetchJson(`/mcp/servers/${enc(serverId)}/config`, {
      method: 'PUT',
      body,
    });
  }

  deleteMcpServerConfig(
    serverId: string,
    expectedRevision: number
  ): Promise<McpServerConfigDeleteResponse> {
    return this.transport.fetchJson(
      withQuery(`/mcp/servers/${enc(serverId)}/config`, {
        expected_revision: expectedRevision,
      }),
      { method: 'DELETE' }
    );
  }

  checkMcpServer(serverId: string): Promise<McpServerCheckResponse> {
    return this.transport.fetchJson(`/mcp/servers/${enc(serverId)}/check`, {
      method: 'POST',
      body: {},
    });
  }

  revokeMcpServerGrants(serverId: string): Promise<McpRevokeServerGrantsResponse> {
    return this.transport.fetchJson(`/mcp/servers/${enc(serverId)}/grants`, {
      method: 'DELETE',
    });
  }

  revokeMcpToolGrant(
    serverId: string,
    normalizedToolName: string
  ): Promise<McpRevokeToolGrantResponse> {
    return this.transport.fetchJson(
      `/mcp/servers/${enc(serverId)}/grants/${enc(normalizedToolName)}`,
      { method: 'DELETE' }
    );
  }

  listMcpGrants(serverId: string): Promise<McpGrantListResponse> {
    return this.transport.fetchJson(withQuery('/mcp/grants', { server_id: serverId }));
  }

  // --- Programs, Shell Runs, Artifacts & Ops (7 ops) ---

  listPrograms(): Promise<Record<string, unknown>> {
    return this.transport.fetchJson('/programs');
  }

  listProgramRuns(params?: {
    session_id?: string;
    program_id?: string;
    intent_id?: string;
    limit?: number;
  }): Promise<ProgramRunListResponse> {
    return this.transport.fetchJson(withQuery('/programs/runs', params ?? {}));
  }

  listShellRuns(sessionId: string): Promise<ShellRunListResponse> {
    return this.transport.fetchJson(`/sessions/${enc(sessionId)}/shell-runs`);
  }

  cancelShellRun(
    sessionId: string,
    handleId: string,
    waitSecs?: number
  ): Promise<Record<string, unknown>> {
    return this.transport.fetchJson(
      `/sessions/${enc(sessionId)}/shell-runs/${enc(handleId)}/cancel`,
      {
        method: 'POST',
        body: waitSecs !== undefined ? { wait_secs: waitSecs } : {},
      }
    );
  }

  readOutputArtifact(
    sessionId: string,
    artifactId: string,
    params?: OutputArtifactReadParams
  ): Promise<OutputArtifactResponse> {
    return this.transport.fetchJson(
      withQuery(`/sessions/${enc(sessionId)}/output-artifacts/${enc(artifactId)}`, {
        stream: params?.stream,
        offset_bytes: params?.offset_bytes,
        limit_bytes: params?.limit_bytes,
        grep_pattern: params?.grep_pattern,
      })
    );
  }

  getOpsMetrics(query?: OpsMetricsQuery): Promise<OpsMetricsResponse> {
    return this.transport.fetchJson(withQuery('/ops/metrics', { ...(query ?? {}) }));
  }

  getOpsExecpolicy(): Promise<Record<string, unknown>> {
    return this.transport.fetchJson('/ops/execpolicy');
  }

  // --- Provider / Model / Profile Control (8 ops) ---

  getProviderStatus(): Promise<ProviderStatusResponse> {
    return this.transport.fetchJson('/provider/status');
  }

  listProviderModels(): Promise<ProviderModelsResponse> {
    return this.transport.fetchJson('/provider/models');
  }

  switchProviderModel(body: SwitchModelRequest): Promise<SwitchModelResponse> {
    return this.transport.fetchJson('/provider/model', { method: 'PUT', body });
  }

  listProviderProfiles(): Promise<ProviderProfilesResponse> {
    return this.transport.fetchJson('/provider/profiles');
  }

  switchProviderProfile(
    body: SwitchProviderProfileRequest
  ): Promise<SwitchProviderProfileResponse> {
    return this.transport.fetchJson('/provider/profile', { method: 'PUT', body });
  }

  upsertProviderProfile(
    profileName: string,
    body: UpsertProviderProfileRequest
  ): Promise<UpsertProviderProfileResponse> {
    return this.transport.fetchJson(`/provider/profiles/${enc(profileName)}`, {
      method: 'PUT',
      body,
    });
  }

  deleteProviderProfile(
    profileName: string,
    expectedRevision: number
  ): Promise<DeleteProviderProfileResponse> {
    return this.transport.fetchJson(
      withQuery(`/provider/profiles/${enc(profileName)}`, {
        expected_revision: expectedRevision,
      }),
      { method: 'DELETE' }
    );
  }

  testProviderProfile(profileName: string): Promise<ProviderProfileTestResponse> {
    return this.transport.fetchJson(`/provider/profiles/${enc(profileName)}/test`, {
      method: 'POST',
      body: {},
    });
  }

  // --- ZenKB Config (4 ops) ---

  getZenKbConfig(): Promise<ZenKbConfigResponse> {
    return this.transport.fetchJson('/config/zenkb');
  }

  updateZenKbConfig(body: UpdateZenKbConfigRequest): Promise<ZenKbConfigResponse> {
    return this.transport.fetchJson('/config/zenkb', { method: 'PUT', body });
  }

  testZenKbConfig(body?: TestZenKbConfigRequest): Promise<ZenKbTestResponse> {
    return this.transport.fetchJson('/config/zenkb/test', {
      method: 'POST',
      body: body ?? {},
    });
  }

  listZenKbCollections(): Promise<ZenKbCollectionsResponse> {
    return this.transport.fetchJson('/config/zenkb/collections');
  }

  // --- Web Search Config (3 ops) ---

  getWebSearchConfig(): Promise<WebSearchConfigResponse> {
    return this.transport.fetchJson('/config/web-search');
  }

  updateWebSearchConfig(body: UpdateWebSearchConfigRequest): Promise<WebSearchConfigResponse> {
    return this.transport.fetchJson('/config/web-search', { method: 'PUT', body });
  }

  testWebSearchConfig(body?: TestWebSearchConfigRequest): Promise<WebSearchTestResponse> {
    return this.transport.fetchJson('/config/web-search/test', {
      method: 'POST',
      body: body ?? {},
    });
  }

  // --- Skills Discovery Config (2 ops) ---

  getSkillsConfig(): Promise<SkillsConfigResponse> {
    return this.transport.fetchJson('/config/skills');
  }

  updateSkillsConfig(body: UpdateSkillsConfigRequest): Promise<SkillsConfigResponse> {
    return this.transport.fetchJson('/config/skills', { method: 'PUT', body });
  }

  // --- Readonly Workspace Files (3 ops) ---

  listSessionFiles(
    sessionId: string,
    params?: { path?: string; depth?: number; limit?: number }
  ): Promise<FileListResponse> {
    return this.transport.fetchJson(
      withQuery(`/sessions/${enc(sessionId)}/files`, params ?? {})
    );
  }

  readSessionFileContent(
    sessionId: string,
    params: { path: string; offset_bytes?: number; limit_bytes?: number }
  ): Promise<FileContentResponse> {
    return this.transport.fetchJson(
      withQuery(`/sessions/${enc(sessionId)}/files/content`, params)
    );
  }

  searchSessionFiles(
    sessionId: string,
    params: { q: string; path?: string; case_sensitive?: boolean; limit?: number }
  ): Promise<FileSearchResponse> {
    return this.transport.fetchJson(
      withQuery(`/sessions/${enc(sessionId)}/files/search`, params)
    );
  }

  // --- Scoped Memories (4 ops) ---

  listMemories(params?: {
    workspace_id?: string;
    session_id?: string;
    scope?: string;
    external_scope?: string;
    limit?: number;
  }): Promise<MemoryListResponse> {
    return this.transport.fetchJson(withQuery('/memories', params ?? {}));
  }

  rememberMemory(body: RememberMemoryRequest): Promise<MemoryItemResponse> {
    // v0.34.0 rejects a session ID on workspace-scoped writes, even when
    // the caller has an active session in that workspace.
    const payload = { ...body };
    if (payload.scope === 'WORKSPACE') delete payload.session_id;
    return this.transport.fetchJson('/memories', { method: 'POST', body: payload });
  }

  recallMemories(body: RecallMemoriesRequest): Promise<RecallMemoriesResponse> {
    return this.transport.fetchJson('/memories/recall', { method: 'POST', body });
  }

  deleteMemory(memoryId: string): Promise<Record<string, unknown>> {
    return this.transport.fetchJson(`/memories/${enc(memoryId)}`, { method: 'DELETE' });
  }
}
