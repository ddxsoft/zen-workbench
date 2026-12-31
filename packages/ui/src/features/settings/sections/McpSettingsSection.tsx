import { useCallback, useEffect, useState } from 'react';
import { ArrowUpRight, Globe, Plug, RefreshCw, ShieldCheck, Trash2 } from 'lucide-react';
import { WorkbenchApiError, type McpServerSnapshot } from '@zen-agent/workbench-sdk';
import { useWorkbenchStore } from '../../../store/workbenchStore.js';
import { CapabilityBadge } from '../components/CapabilityBadge.js';
import { ConfigSnippetCard } from '../components/ConfigSnippetCard.js';
import { formatMcpServerToml, type McpServerDraft } from '../configGenerators.js';

export interface McpSettingsSectionProps {
  onClose: () => void;
}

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
  const [banner, setBanner] = useState<{ kind: 'info' | 'warning' | 'error'; text: string } | null>(
    null
  );
  const [draft, setDraft] = useState<McpServerDraft>({
    serverId: 'filesystem_readonly',
    displayName: 'Filesystem Readonly',
    transport: 'stdio',
    command: 'npx',
    args: '-y, @modelcontextprotocol/server-filesystem, .',
    envVars: '',
    url: 'https://mcp.example.com/sse',
    headerEnvs: 'MCP_API_KEY',
    networkScope: 'https://mcp.example.com',
    readOnly: true,
    enabled: true,
  });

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

  const tomlSnippet = formatMcpServerToml(draft);
  const safeId = draft.serverId.trim() || 'custom_server';

  return (
    <div data-testid="settings-section-mcp" className="space-y-5 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-slate-600 dark:text-slate-400">
          Inspect live MCP servers, health-check tools, revoke grants, and generate server TOML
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
        <div className="flex items-center justify-between gap-2">
          <h3 className="flex items-center gap-1.5 font-semibold text-slate-800 dark:text-slate-100">
            <Plug className="h-3.5 w-3.5" />
            <span>Configured Servers ({servers.length})</span>
          </h3>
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

        {servers.length === 0 ? (
          <p className="rounded-lg border border-slate-200 bg-white p-3 text-[11px] text-slate-400 dark:border-slate-700 dark:bg-slate-900">
            No MCP servers configured.
          </p>
        ) : (
          <div className="space-y-1.5">
            {servers.map((srv) => (
              <div
                key={srv.server_id}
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
                    {srv.read_only ? 'read-only' : `active grants: ${srv.active_mutation_grant_count ?? 0}`}
                  </div>
                </div>
                {controlsEnabled && (
                  <div className="flex items-center gap-1.5">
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
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="space-y-3 border-t border-slate-200 pt-4 dark:border-slate-700">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="font-semibold text-slate-800 dark:text-slate-100">
              MCP Server Config Builder
            </h3>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Generate a valid <code>.zen-agent/mcp/{safeId}.toml</code> definition.
            </p>
          </div>
          <button
            type="button"
            disabled={!canWrite}
            title={
              canWrite ? 'Save MCP server config' : 'Requires engine flag: mcp_config_write'
            }
            className="rounded-md bg-slate-900 px-3 py-1 text-[11px] font-medium text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-white"
          >
            Save MCP Server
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
              value={draft.serverId}
              onChange={(e) => setDraft({ ...draft, serverId: e.target.value })}
              className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
            />
          </label>
          <label className="space-y-1">
            <span className="block text-[11px] font-medium text-slate-700 dark:text-slate-300">
              Display Name
            </span>
            <input
              type="text"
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
          <div className="flex items-center gap-4 pt-5 text-[11px] text-slate-700 dark:text-slate-300">
            <label className="inline-flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={draft.readOnly}
                onChange={(e) => setDraft({ ...draft, readOnly: e.target.checked })}
                className="h-3.5 w-3.5 accent-slate-900 dark:accent-slate-200"
              />
              <span>Read-only</span>
            </label>
            <label className="inline-flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={draft.enabled}
                onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })}
                className="h-3.5 w-3.5 accent-slate-900 dark:accent-slate-200"
              />
              <span>Enabled</span>
            </label>
          </div>

          {draft.transport === 'stdio' ? (
            <>
              <label className="space-y-1">
                <span className="block text-[11px] font-medium text-slate-700 dark:text-slate-300">
                  Command
                </span>
                <input
                  type="text"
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
                  value={draft.args}
                  onChange={(e) => setDraft({ ...draft, args: e.target.value })}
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
                  value={draft.url}
                  onChange={(e) => setDraft({ ...draft, url: e.target.value })}
                  className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
                />
              </label>
              <label className="space-y-1">
                <span className="block text-[11px] font-medium text-slate-700 dark:text-slate-300">
                  Header Env Vars
                </span>
                <input
                  type="text"
                  value={draft.headerEnvs}
                  onChange={(e) => setDraft({ ...draft, headerEnvs: e.target.value })}
                  className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
                />
              </label>
              <label className="space-y-1">
                <span className="block text-[11px] font-medium text-slate-700 dark:text-slate-300">
                  Network Scope
                </span>
                <input
                  type="text"
                  value={draft.networkScope}
                  onChange={(e) => setDraft({ ...draft, networkScope: e.target.value })}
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
          helperText="Place this file inside .zen-agent/mcp/ or wait for mcp_config_write support in zen-personal."
        />
      </section>
    </div>
  );
}
