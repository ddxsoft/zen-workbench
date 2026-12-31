import { useCallback, useEffect, useState } from 'react';
import { ArrowUpRight, Globe, Pencil, Plug, Plus, RefreshCw, ShieldCheck, Trash2 } from 'lucide-react';
import {
  WorkbenchApiError,
  type McpHeaderEnvBinding,
  type McpServerConfigResponse,
  type McpServerConfigUpsertRequest,
  type McpServerSnapshot,
  type McpStartupPolicy,
} from '@zen-agent/workbench-sdk';
import { useWorkbenchStore } from '../../../store/workbenchStore.js';
import { CapabilityBadge } from '../components/CapabilityBadge.js';
import { ConfigSnippetCard } from '../components/ConfigSnippetCard.js';
import {
  formatMcpServerToml,
  splitListInput,
  type McpServerDraft,
} from '../configGenerators.js';

export interface McpSettingsSectionProps {
  onClose: () => void;
}

const DEFAULT_DRAFT: McpServerDraft = {
  serverId: 'filesystem_readonly',
  displayName: 'Filesystem Readonly',
  transport: 'stdio',
  command: 'npx',
  args: '-y, @modelcontextprotocol/server-filesystem, .',
  envVars: '',
  url: 'https://mcp.example.com/sse',
  headerEnvs: 'MCP_API_KEY',
  networkScope: '',
  readOnly: true,
  enabled: true,
};

export function McpSettingsSection({ onClose }: McpSettingsSectionProps) {
  const client = useWorkbenchStore((s) => s.client);
  const capabilities = useWorkbenchStore((s) => s.capabilities);
  const setActiveInspectorTab = useWorkbenchStore((s) => s.setActiveInspectorTab);
  const reportError = useWorkbenchStore((s) => s.reportError);

  const controlsEnabled = Boolean(capabilities?.features.mcp_controls);
  const canWrite = Boolean(capabilities?.features.mcp_config_write);

  const [servers, setServers] = useState<McpServerSnapshot[]>([]);
  const [checkingId, setCheckingId] = useState<string | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [loadingServerId, setLoadingServerId] = useState<string | null>(null);
  const [deletingServerId, setDeletingServerId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [banner, setBanner] = useState<{ kind: 'info' | 'warning' | 'error'; text: string } | null>(
    null
  );

  const [editingServerId, setEditingServerId] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const [draft, setDraft] = useState<McpServerDraft>(DEFAULT_DRAFT);
  const [workingDir, setWorkingDir] = useState('');
  const [startupPolicy, setStartupPolicy] = useState<McpStartupPolicy>('manual');
  const [allowLocalhost, setAllowLocalhost] = useState(false);
  const [allowInsecureHttp, setAllowInsecureHttp] = useState(false);
  const [authBearerEnvVar, setAuthBearerEnvVar] = useState('');
  const [xApiKeyEnvVar, setXApiKeyEnvVar] = useState('');
  const [operatorAttestReadOnly, setOperatorAttestReadOnly] = useState(false);
  const [allowedMutationTools, setAllowedMutationTools] = useState('');
  const [mutationRiskClass, setMutationRiskClass] = useState('write_workspace');
  const [mutationScope, setMutationScope] = useState('');
  const [loadedNetworkScope, setLoadedNetworkScope] = useState('');

  const loadServers = useCallback(async () => {
    if (!client) return;
    try {
      const res = await client.listMcpServers();
      setServers(res.items);
    } catch (err) {
      reportError(err, 'Failed to load MCP servers');
    }
  }, [client, reportError]);

  useEffect(() => {
    void loadServers();
  }, [loadServers]);

  const applyConfigResponse = useCallback((res: McpServerConfigResponse) => {
    const cfg = res.config;
    const bearer = cfg.header_envs?.find(
      (h) => h.name === 'Authorization' && h.value_format === 'bearer'
    )?.env_var;
    const xApiKey = cfg.header_envs?.find((h) => h.name === 'X-API-Key')?.env_var;
    const headerSummary = [bearer, xApiKey].filter(Boolean).join(', ');

    setEditingServerId(res.server_id);
    setRevision(res.revision);
    setWorkingDir(cfg.working_dir ?? '');
    setStartupPolicy(cfg.startup_policy ?? 'manual');
    setAllowLocalhost(Boolean(cfg.allow_localhost));
    setAllowInsecureHttp(Boolean(cfg.allow_insecure_http));
    setAuthBearerEnvVar(bearer ?? '');
    setXApiKeyEnvVar(xApiKey ?? '');
    setOperatorAttestReadOnly(Boolean(cfg.operator_attest_read_only));
    setAllowedMutationTools((cfg.allowed_mutation_tools ?? []).join(', '));
    setMutationRiskClass(cfg.mutation_risk_class ?? 'write_workspace');
    setMutationScope(cfg.mutation_scope ?? '');
    setLoadedNetworkScope(cfg.network_scope ?? '');
    setDraft({
      serverId: res.server_id,
      displayName: cfg.display_name || res.server_id,
      transport: cfg.transport,
      command: cfg.command ?? '',
      args: (cfg.args ?? []).join(', '),
      envVars: (cfg.env_vars ?? []).join(', '),
      url: cfg.url ?? '',
      headerEnvs: headerSummary,
      networkScope: cfg.network_scope ?? '',
      readOnly: cfg.read_only,
      enabled: cfg.enabled,
    });
  }, []);

  const handleNewServer = () => {
    setEditingServerId(null);
    setRevision(0);
    setDraft(DEFAULT_DRAFT);
    setWorkingDir('');
    setStartupPolicy('manual');
    setAllowLocalhost(false);
    setAllowInsecureHttp(false);
    setAuthBearerEnvVar('');
    setXApiKeyEnvVar('');
    setOperatorAttestReadOnly(false);
    setAllowedMutationTools('');
    setMutationRiskClass('write_workspace');
    setMutationScope('');
    setLoadedNetworkScope('');
    setBanner(null);
  };

  const handleEditServer = async (serverId: string) => {
    if (!client || !canWrite) return;
    setLoadingServerId(serverId);
    setBanner(null);
    try {
      const res = await client.getMcpServerConfig(serverId);
      applyConfigResponse(res);
      setBanner({
        kind: 'info',
        text: `Loaded configuration for "${serverId}" (rev ${res.revision}).`,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : `Failed to load config for ${serverId}`;
      setBanner({ kind: 'error', text: msg });
      reportError(err, msg);
    } finally {
      setLoadingServerId(null);
    }
  };

  const handleSaveServer = async () => {
    if (!client || !canWrite) return;
    const serverId = (editingServerId ?? draft.serverId).trim();
    if (!serverId) {
      setBanner({ kind: 'error', text: 'Server ID is required.' });
      return;
    }

    const headerEnvs: McpHeaderEnvBinding[] = [];
    if (draft.transport !== 'stdio') {
      if (authBearerEnvVar.trim()) {
        headerEnvs.push({
          name: 'Authorization',
          env_var: authBearerEnvVar.trim(),
          value_format: 'bearer',
        });
      }
      if (xApiKeyEnvVar.trim()) {
        headerEnvs.push({
          name: 'X-API-Key',
          env_var: xApiKeyEnvVar.trim(),
          value_format: 'raw',
        });
      }
    }

    const isRemote = draft.transport !== 'stdio';
    const effectiveAllowInsecure = isRemote && !draft.readOnly ? false : allowInsecureHttp;
    const mutationTools = splitListInput(allowedMutationTools);

    const body: McpServerConfigUpsertRequest = {
      expected_revision: revision,
      ...(draft.displayName.trim() ? { display_name: draft.displayName.trim() } : {}),
      enabled: draft.enabled,
      transport: draft.transport,
      startup_policy: startupPolicy,
      read_only: draft.readOnly,
      ...(draft.readOnly ? { operator_attest_read_only: operatorAttestReadOnly } : {}),
      ...(draft.transport === 'stdio'
        ? {
            ...(draft.command.trim() ? { command: draft.command.trim() } : {}),
            args: splitListInput(draft.args),
            ...(workingDir.trim() ? { working_dir: workingDir.trim() } : {}),
            env_vars: splitListInput(draft.envVars),
          }
        : {
            ...(draft.url.trim() ? { url: draft.url.trim() } : {}),
            header_envs: headerEnvs,
            allow_localhost: allowLocalhost,
            allow_insecure_http: effectiveAllowInsecure,
          }),
      ...(!draft.readOnly
        ? {
            allowed_mutation_tools: mutationTools,
            ...(mutationRiskClass.trim() ? { mutation_risk_class: mutationRiskClass.trim() } : {}),
            ...(mutationScope.trim() ? { mutation_scope: mutationScope.trim() } : {}),
          }
        : {}),
    };

    setSaving(true);
    setBanner(null);
    try {
      const res = await client.upsertMcpServerConfig(serverId, body);
      applyConfigResponse(res);
      await loadServers();
      setBanner({
        kind: 'info',
        text: `Saved MCP server "${res.server_id}" (rev ${res.revision})${res.hot_reloaded ? ' · hot-reloaded' : ''}.`,
      });
    } catch (err) {
      if (err instanceof WorkbenchApiError && err.status === 409) {
        await loadServers();
        if (editingServerId) {
          await client
            .getMcpServerConfig(editingServerId)
            .then(applyConfigResponse)
            .catch(() => {});
        }
        setBanner({
          kind: 'warning',
          text: `MCP config conflict for "${serverId}" (409: stale revision or operation in flight). Reloaded latest state.`,
        });
      } else {
        const msg = err instanceof Error ? err.message : `Failed to save MCP server "${serverId}"`;
        setBanner({ kind: 'error', text: msg });
        reportError(err, msg);
      }
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteServer = async (serverId: string) => {
    if (!client || !canWrite) return;
    setDeletingServerId(serverId);
    setBanner(null);
    try {
      let targetRev = revision;
      if (editingServerId !== serverId) {
        const current = await client.getMcpServerConfig(serverId);
        targetRev = current.revision;
      }
      const res = await client.deleteMcpServerConfig(serverId, targetRev);
      setConfirmDeleteId(null);
      if (editingServerId === serverId) {
        handleNewServer();
      }
      await loadServers();
      setBanner({
        kind: 'info',
        text: `Deleted MCP server "${res.server_id}" (revoked ${res.revoked_grant_count} grant(s))${res.hot_reloaded ? ' · hot-reloaded' : ''}.`,
      });
    } catch (err) {
      setConfirmDeleteId(null);
      if (err instanceof WorkbenchApiError && err.status === 409) {
        await loadServers();
        setBanner({
          kind: 'warning',
          text: `Cannot delete "${serverId}" right now (409 conflict). Refreshed server list.`,
        });
      } else {
        const msg = err instanceof Error ? err.message : `Failed to delete MCP server "${serverId}"`;
        setBanner({ kind: 'error', text: msg });
        reportError(err, msg);
      }
    } finally {
      setDeletingServerId(null);
    }
  };

  const handleCheck = async (serverId: string) => {
    if (!client) return;
    setCheckingId(serverId);
    setBanner(null);
    try {
      const res = await client.checkMcpServer(serverId);
      setServers((prev) =>
        prev.some((s) => s.server_id === res.server.server_id)
          ? prev.map((s) => (s.server_id === res.server.server_id ? res.server : s))
          : [...prev, res.server]
      );
      setBanner({
        kind: 'info',
        text: `Check completed for ${serverId}: ${res.check.message} (${res.check.tool_count} tools).`,
      });
    } catch (err) {
      if (err instanceof WorkbenchApiError && err.status === 409) {
        setBanner({
          kind: 'warning',
          text: `Check already in flight for ${serverId} (409 conflict).`,
        });
      } else {
        const msg = err instanceof Error ? err.message : `Failed to check ${serverId}`;
        setBanner({ kind: 'error', text: msg });
        reportError(err, msg);
      }
    } finally {
      setCheckingId(null);
    }
  };

  const handleRevokeAll = async (serverId: string) => {
    if (!client) return;
    setRevokingId(serverId);
    setBanner(null);
    try {
      const res = await client.revokeMcpServerGrants(serverId);
      await loadServers();
      setBanner({
        kind: 'info',
        text: `Revoked ${res.revoked_count} grant(s) for ${serverId}.`,
      });
    } catch (err) {
      if (err instanceof WorkbenchApiError && err.status === 409) {
        setBanner({
          kind: 'warning',
          text: `Cannot revoke grants for ${serverId} while a check is running (409).`,
        });
      } else {
        const msg = err instanceof Error ? err.message : `Failed to revoke grants for ${serverId}`;
        setBanner({ kind: 'error', text: msg });
        reportError(err, msg);
      }
    } finally {
      setRevokingId(null);
    }
  };

  const headerEnvSummary = canWrite
    ? [authBearerEnvVar.trim(), xApiKeyEnvVar.trim()].filter(Boolean).join(', ')
    : draft.headerEnvs;
  const tomlSnippet = formatMcpServerToml({
    ...draft,
    headerEnvs: headerEnvSummary,
    networkScope: canWrite ? loadedNetworkScope : draft.networkScope,
  });
  const safeId = (editingServerId ?? draft.serverId).trim() || 'custom_server';

  return (
    <div data-testid="settings-section-mcp" className="space-y-5 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-slate-600 dark:text-slate-400">
          Inspect live MCP servers, health-check tools, revoke grants, and manage server TOML
          configs.
        </p>
        <div className="flex items-center gap-1.5">
          <CapabilityBadge enabled={controlsEnabled} flagName="mcp_controls" liveLabel="Controls Live" />
          <CapabilityBadge enabled={canWrite} flagName="mcp_config_write" />
        </div>
      </div>

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <div
          className={`flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-[11px] ${
            capabilities?.features.mcp_write
              ? 'border-emerald-200 bg-emerald-50 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200'
              : 'border-slate-200 bg-slate-50 text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-400'
          }`}
        >
          <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
          <span>Stdio Write: {capabilities?.features.mcp_write ? 'Ready' : 'Readonly'}</span>
        </div>
        <div
          className={`flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-[11px] ${
            capabilities?.features.mcp_remote_write
              ? 'border-emerald-200 bg-emerald-50 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200'
              : 'border-slate-200 bg-slate-50 text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-400'
          }`}
        >
          <Globe className="h-3.5 w-3.5 shrink-0" />
          <span>
            Remote Write: {capabilities?.features.mcp_remote_write ? 'Ready' : 'Readonly'}
          </span>
        </div>
      </div>

      {banner && (
        <div
          role={banner.kind === 'error' ? 'alert' : 'status'}
          className={`rounded-md border px-3 py-1.5 text-[11px] ${
            banner.kind === 'error'
              ? 'border-rose-300 bg-rose-50 text-rose-800 dark:border-rose-800 dark:bg-rose-950/50 dark:text-rose-200'
              : banner.kind === 'warning'
                ? 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-200'
                : 'border-sky-200 bg-sky-50 text-sky-900 dark:border-sky-800 dark:bg-sky-950/50 dark:text-sky-200'
          }`}
        >
          {banner.text}
        </div>
      )}

      <section className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="flex items-center gap-1.5 font-semibold text-slate-800 dark:text-slate-100">
            <Plug className="h-3.5 w-3.5" />
            <span>Configured Servers ({servers.length})</span>
          </h3>
          <div className="flex items-center gap-1.5">
            {canWrite && (
              <button
                type="button"
                onClick={handleNewServer}
                className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
              >
                <Plus className="h-3 w-3" />
                <span>New Server</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setActiveInspectorTab('mcp');
                onClose();
              }}
              className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
            >
              <span>Open MCP Tab</span>
              <ArrowUpRight className="h-3 w-3" />
            </button>
          </div>
        </div>

        {servers.length === 0 ? (
          <p className="rounded-lg border border-slate-200 bg-white p-3 text-[11px] text-slate-400 dark:border-slate-700 dark:bg-slate-900">
            No MCP servers configured.
          </p>
        ) : (
          <div className="space-y-1.5">
            {servers.map((srv) => (
              <div
                key={srv.server_id}
                data-testid={`mcp-settings-row-${srv.server_id}`}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white p-2.5 dark:border-slate-700 dark:bg-slate-900"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="flex items-center gap-1.5">
                    <span className="font-mono text-[11px] font-semibold text-slate-900 dark:text-slate-100">
                      {srv.display_name || srv.server_id}
                    </span>
                    <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                      {srv.transport}
                    </span>
                    <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-700 dark:bg-slate-800 dark:text-slate-200">
                      {srv.runtime_state}
                    </span>
                  </div>
                  <div className="text-[10px] text-slate-500 dark:text-slate-400">
                    {srv.read_only
                      ? 'read-only'
                      : `active grants: ${srv.active_mutation_grant_count ?? 0}`}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {canWrite && (
                    <button
                      type="button"
                      aria-label={`Edit MCP server ${srv.server_id}`}
                      disabled={loadingServerId === srv.server_id}
                      onClick={() => void handleEditServer(srv.server_id)}
                      className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2 py-0.5 text-[10px] text-slate-700 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                    >
                      <Pencil className="h-3 w-3" />
                      <span>{loadingServerId === srv.server_id ? 'Loading...' : 'Edit'}</span>
                    </button>
                  )}
                  {controlsEnabled && (
                    <>
                      <button
                        type="button"
                        disabled={checkingId === srv.server_id}
                        onClick={() => void handleCheck(srv.server_id)}
                        className="inline-flex items-center gap-1 rounded border border-sky-300 bg-sky-50 px-2 py-0.5 text-[10px] font-medium text-sky-900 hover:bg-sky-100 disabled:opacity-50 dark:border-sky-800 dark:bg-sky-950/60 dark:text-sky-200 dark:hover:bg-sky-900/60"
                      >
                        <RefreshCw className="h-3 w-3" />
                        <span>{checkingId === srv.server_id ? 'Checking...' : 'Check'}</span>
                      </button>
                      {!srv.read_only && (
                        <button
                          type="button"
                          disabled={revokingId === srv.server_id}
                          onClick={() => void handleRevokeAll(srv.server_id)}
                          className="inline-flex items-center gap-1 rounded border border-rose-300 bg-white px-2 py-0.5 text-[10px] text-rose-700 hover:bg-rose-50 disabled:opacity-50 dark:border-rose-800 dark:bg-slate-900 dark:text-rose-300 dark:hover:bg-rose-950/50"
                        >
                          <Trash2 className="h-3 w-3" />
                          <span>Revoke Grants</span>
                        </button>
                      )}
                    </>
                  )}
                  {canWrite && confirmDeleteId !== srv.server_id && (
                    <button
                      type="button"
                      aria-label={`Delete MCP server ${srv.server_id}`}
                      disabled={deletingServerId === srv.server_id}
                      onClick={() => setConfirmDeleteId(srv.server_id)}
                      className="inline-flex items-center gap-1 rounded border border-rose-300 bg-white px-2 py-0.5 text-[10px] text-rose-700 hover:bg-rose-50 disabled:opacity-50 dark:border-rose-800 dark:bg-slate-900 dark:text-rose-300"
                    >
                      <Trash2 className="h-3 w-3" />
                      <span>Delete</span>
                    </button>
                  )}
                  {canWrite && confirmDeleteId === srv.server_id && (
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        disabled={deletingServerId === srv.server_id}
                        onClick={() => void handleDeleteServer(srv.server_id)}
                        className="rounded bg-rose-600 px-2 py-0.5 text-[10px] font-medium text-white hover:bg-rose-700 disabled:opacity-50"
                      >
                        {deletingServerId === srv.server_id ? 'Deleting...' : 'Confirm'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(null)}
                        className="rounded border border-slate-300 px-1.5 py-0.5 text-[10px] text-slate-600 dark:border-slate-600 dark:text-slate-300"
                      >
                        Cancel
                      </button>
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="space-y-3 border-t border-slate-200 pt-4 dark:border-slate-700">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="font-semibold text-slate-800 dark:text-slate-100">
              {editingServerId
                ? `Edit MCP Server "${editingServerId}" (rev ${revision})`
                : 'MCP Server Config Builder'}
            </h3>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Manages <code>.zen-agent/mcp/{safeId}.toml</code> using env var references only.
            </p>
          </div>
          <button
            type="button"
            disabled={!canWrite || saving}
            onClick={() => void handleSaveServer()}
            title={canWrite ? 'Save MCP server config' : 'Requires engine flag: mcp_config_write'}
            className="rounded-md bg-slate-900 px-3 py-1 text-[11px] font-medium text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-white"
          >
            {saving ? 'Saving...' : 'Save MCP Server'}
          </button>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="space-y-1">
            <span className="block text-[11px] font-medium text-slate-700 dark:text-slate-300">
              Server ID
            </span>
            <input
              type="text"
              aria-label="MCP Server ID"
              disabled={Boolean(editingServerId) && canWrite}
              value={draft.serverId}
              onChange={(e) => setDraft({ ...draft, serverId: e.target.value })}
              className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 disabled:opacity-60 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
            />
          </label>
          <label className="space-y-1">
            <span className="block text-[11px] font-medium text-slate-700 dark:text-slate-300">
              Display Name
            </span>
            <input
              type="text"
              aria-label="MCP Display Name"
              value={draft.displayName}
              onChange={(e) => setDraft({ ...draft, displayName: e.target.value })}
              className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
            />
          </label>
          <label className="space-y-1">
            <span className="block text-[11px] font-medium text-slate-700 dark:text-slate-300">
              Transport
            </span>
            <select
              aria-label="MCP Transport"
              value={draft.transport}
              onChange={(e) =>
                setDraft({ ...draft, transport: e.target.value as McpServerDraft['transport'] })
              }
              className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
            >
              <option value="stdio">stdio (local process / Docker)</option>
              <option value="http">http (streamable HTTP)</option>
              <option value="sse">sse (remote SSE)</option>
            </select>
          </label>
          <label className="space-y-1">
            <span className="block text-[11px] font-medium text-slate-700 dark:text-slate-300">
              Startup Policy
            </span>
            <select
              aria-label="MCP Startup Policy"
              value={startupPolicy}
              onChange={(e) => setStartupPolicy(e.target.value as McpStartupPolicy)}
              className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
            >
              <option value="manual">manual</option>
              <option value="auto">auto</option>
              <option value="lazy">lazy</option>
            </select>
          </label>

          <div className="flex flex-wrap items-center gap-4 text-[11px] text-slate-700 dark:text-slate-300 sm:col-span-2">
            <label className="inline-flex items-center gap-1.5">
              <input
                type="checkbox"
                aria-label="MCP Read-only"
                checked={draft.readOnly}
                onChange={(e) => {
                  const nextReadOnly = e.target.checked;
                  setDraft({ ...draft, readOnly: nextReadOnly });
                  if (!nextReadOnly && draft.transport !== 'stdio') {
                    setAllowInsecureHttp(false);
                  }
                }}
                className="h-3.5 w-3.5 accent-slate-900 dark:accent-slate-200"
              />
              <span>Read-only</span>
            </label>
            <label className="inline-flex items-center gap-1.5">
              <input
                type="checkbox"
                aria-label="MCP Enabled"
                checked={draft.enabled}
                onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })}
                className="h-3.5 w-3.5 accent-slate-900 dark:accent-slate-200"
              />
              <span>Enabled</span>
            </label>
            {draft.readOnly && (
              <label className="inline-flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={operatorAttestReadOnly}
                  onChange={(e) => setOperatorAttestReadOnly(e.target.checked)}
                  className="h-3.5 w-3.5 accent-slate-900 dark:accent-slate-200"
                />
                <span>Operator attest read-only</span>
              </label>
            )}
          </div>

          {draft.transport === 'stdio' ? (
            <>
              <label className="space-y-1">
                <span className="block text-[11px] font-medium text-slate-700 dark:text-slate-300">
                  Command
                </span>
                <input
                  type="text"
                  aria-label="MCP Command"
                  value={draft.command}
                  onChange={(e) => setDraft({ ...draft, command: e.target.value })}
                  className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
                />
              </label>
              <label className="space-y-1">
                <span className="block text-[11px] font-medium text-slate-700 dark:text-slate-300">
                  Env Vars (names only)
                </span>
                <input
                  type="text"
                  aria-label="MCP Env Vars"
                  value={draft.envVars}
                  onChange={(e) => setDraft({ ...draft, envVars: e.target.value })}
                  placeholder="GITHUB_TOKEN, NODE_ENV"
                  className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
                />
              </label>
              <label className="space-y-1 sm:col-span-2">
                <span className="block text-[11px] font-medium text-slate-700 dark:text-slate-300">
                  Args (comma or newline separated)
                </span>
                <input
                  type="text"
                  aria-label="MCP Args"
                  value={draft.args}
                  onChange={(e) => setDraft({ ...draft, args: e.target.value })}
                  className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
                />
              </label>
              <label className="space-y-1 sm:col-span-2">
                <span className="block text-[11px] font-medium text-slate-700 dark:text-slate-300">
                  Working Directory (optional)
                </span>
                <input
                  type="text"
                  aria-label="MCP Working Directory"
                  value={workingDir}
                  onChange={(e) => setWorkingDir(e.target.value)}
                  placeholder="."
                  className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
                />
              </label>
            </>
          ) : (
            <>
              <label className="space-y-1 sm:col-span-2">
                <span className="block text-[11px] font-medium text-slate-700 dark:text-slate-300">
                  Remote Server URL
                </span>
                <input
                  type="text"
                  aria-label="MCP Remote URL"
                  value={draft.url}
                  onChange={(e) => setDraft({ ...draft, url: e.target.value })}
                  className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
                />
              </label>
              <label className="space-y-1">
                <span className="block text-[11px] font-medium text-slate-700 dark:text-slate-300">
                  Authorization Bearer Env Var
                </span>
                <input
                  type="text"
                  aria-label="MCP Authorization Bearer Env Var"
                  value={authBearerEnvVar}
                  onChange={(e) => setAuthBearerEnvVar(e.target.value)}
                  placeholder="GITHUB_TOKEN"
                  className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
                />
              </label>
              <label className="space-y-1">
                <span className="block text-[11px] font-medium text-slate-700 dark:text-slate-300">
                  X-API-Key Env Var
                </span>
                <input
                  type="text"
                  aria-label="MCP X-API-Key Env Var"
                  value={xApiKeyEnvVar}
                  onChange={(e) => setXApiKeyEnvVar(e.target.value)}
                  placeholder="MCP_API_KEY"
                  className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
                />
              </label>
              <div className="flex flex-wrap items-center gap-4 text-[11px] text-slate-700 dark:text-slate-300 sm:col-span-2">
                <label className="inline-flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={allowLocalhost}
                    onChange={(e) => setAllowLocalhost(e.target.checked)}
                    className="h-3.5 w-3.5 accent-slate-900 dark:accent-slate-200"
                  />
                  <span>Allow localhost</span>
                </label>
                <label className="inline-flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    disabled={!draft.readOnly}
                    checked={draft.readOnly ? allowInsecureHttp : false}
                    onChange={(e) => setAllowInsecureHttp(e.target.checked)}
                    className="h-3.5 w-3.5 accent-slate-900 dark:accent-slate-200"
                  />
                  <span>Allow insecure HTTP (read-only only)</span>
                </label>
              </div>
              {loadedNetworkScope && (
                <p className="font-mono text-[10px] text-slate-500 dark:text-slate-400 sm:col-span-2">
                  Derived network_scope (read-only): {loadedNetworkScope}
                </p>
              )}
            </>
          )}

          {!draft.readOnly && (
            <>
              <label className="space-y-1">
                <span className="block text-[11px] font-medium text-slate-700 dark:text-slate-300">
                  Mutation Risk Class
                </span>
                <select
                  aria-label="MCP Mutation Risk Class"
                  value={mutationRiskClass}
                  onChange={(e) => setMutationRiskClass(e.target.value)}
                  className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
                >
                  <option value="write_workspace">write_workspace</option>
                  <option value="write_external">write_external</option>
                  <option value="vcs_mutation">vcs_mutation</option>
                </select>
              </label>
              <label className="space-y-1">
                <span className="block text-[11px] font-medium text-slate-700 dark:text-slate-300">
                  Mutation Scope (optional)
                </span>
                <input
                  type="text"
                  aria-label="MCP Mutation Scope"
                  value={mutationScope}
                  onChange={(e) => setMutationScope(e.target.value)}
                  placeholder="docs/"
                  className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
                />
              </label>
              <label className="space-y-1 sm:col-span-2">
                <span className="block text-[11px] font-medium text-slate-700 dark:text-slate-300">
                  Allowed Mutation Tools (comma or newline separated)
                </span>
                <input
                  type="text"
                  aria-label="MCP Allowed Mutation Tools"
                  value={allowedMutationTools}
                  onChange={(e) => setAllowedMutationTools(e.target.value)}
                  placeholder="create_issue, update_comment"
                  className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
                />
              </label>
            </>
          )}
        </div>

        <ConfigSnippetCard
          title="Generated MCP Server TOML"
          filenameHint={`.zen-agent/mcp/${safeId}.toml`}
          downloadFilename={`${safeId}.toml`}
          content={tomlSnippet}
          helperText="Env var names only — raw secrets are never written into MCP TOML configs."
        />
      </section>
    </div>
  );
}
