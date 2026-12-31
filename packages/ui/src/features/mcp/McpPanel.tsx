import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, Globe, Plug, RefreshCw, ShieldCheck, Trash2 } from 'lucide-react';
import {
  WorkbenchApiError,
  type McpServerCheckSummary,
  type McpServerSnapshot,
  type McpToolGrantItem,
} from '@zen-agent/workbench-sdk';
import { useWorkbenchStore } from '../../store/workbenchStore.js';

export function McpPanel() {
  const client = useWorkbenchStore((s) => s.client);
  const capabilities = useWorkbenchStore((s) => s.capabilities);
  const reportError = useWorkbenchStore((s) => s.reportError);

  const [servers, setServers] = useState<McpServerSnapshot[]>([]);
  const [selectedServerId, setSelectedServerId] = useState<string | null>(null);
  const [grants, setGrants] = useState<McpToolGrantItem[]>([]);
  const [loadingGrants, setLoadingGrants] = useState(false);
  const [checkingServerIds, setCheckingServerIds] = useState<Record<string, boolean>>({});
  const [confirmRevokeAllId, setConfirmRevokeAllId] = useState<string | null>(null);
  const [revokingKey, setRevokingKey] = useState<string | null>(null);
  const grantsRequestIdRef = useRef(0);
  const [statusBanner, setStatusBanner] = useState<{
    kind: 'info' | 'warning';
    text: string;
  } | null>(null);
  const [lastCheck, setLastCheck] = useState<{
    serverId: string;
    summary: McpServerCheckSummary;
  } | null>(null);

  const controlsEnabled = Boolean(capabilities?.features.mcp_controls);

  const reloadServers = useCallback(async () => {
    if (!client) return;
    const res = await client.listMcpServers();
    setServers(res.items);
  }, [client]);

  useEffect(() => {
    if (!client) return;
    let cancelled = false;
    void client
      .listMcpServers()
      .then((res) => {
        if (!cancelled) setServers(res.items);
      })
      .catch((err) => {
        if (!cancelled) reportError(err, 'Failed to load MCP servers');
      });
    return () => {
      cancelled = true;
    };
  }, [client, reportError]);

  const loadGrants = async (serverId: string) => {
    if (!client) return;
    const reqId = ++grantsRequestIdRef.current;
    setSelectedServerId(serverId);
    setGrants([]);
    setLoadingGrants(true);
    try {
      const res = await client.listMcpGrants(serverId);
      if (grantsRequestIdRef.current !== reqId) return;
      setGrants(res.items);
    } catch (err) {
      if (grantsRequestIdRef.current !== reqId) return;
      reportError(err, 'Failed to load MCP grants');
    } finally {
      if (grantsRequestIdRef.current === reqId) {
        setLoadingGrants(false);
      }
    }
  };

  const handleCheckServer = async (serverId: string) => {
    if (!client) return;
    setCheckingServerIds((prev) => ({ ...prev, [serverId]: true }));
    setStatusBanner(null);
    try {
      const res = await client.checkMcpServer(serverId);
      setLastCheck({ serverId, summary: res.check });
      grantsRequestIdRef.current += 1;
      setSelectedServerId(serverId);
      setLoadingGrants(false);
      setGrants(res.grants);
      setServers((prev) =>
        prev.some((s) => s.server_id === res.server.server_id)
          ? prev.map((s) => (s.server_id === res.server.server_id ? res.server : s))
          : [...prev, res.server]
      );
      setStatusBanner({
        kind: 'info',
        text: `Check completed for ${serverId}: ${res.check.message} (${res.check.tool_count} tools, grant=${res.check.grant_status ?? 'none'})`,
      });
    } catch (err) {
      if (err instanceof WorkbenchApiError && err.status === 409) {
        setStatusBanner({
          kind: 'warning',
          text: `Check already in flight for ${serverId} (409 conflict). Please wait and retry.`,
        });
      } else {
        reportError(err, `Failed to check MCP server ${serverId}`);
      }
    } finally {
      setCheckingServerIds((prev) => {
        const next = { ...prev };
        delete next[serverId];
        return next;
      });
    }
  };

  const handleRevokeAllGrants = async (serverId: string) => {
    if (!client) return;
    setRevokingKey(`all:${serverId}`);
    setStatusBanner(null);
    try {
      const res = await client.revokeMcpServerGrants(serverId);
      setConfirmRevokeAllId(null);
      await reloadServers();
      if (selectedServerId === serverId) {
        const refreshed = await client.listMcpGrants(serverId);
        setGrants(refreshed.items);
      }
      setStatusBanner({
        kind: 'info',
        text: `Revoked ${res.revoked_count} grant(s) for ${serverId}.`,
      });
    } catch (err) {
      if (err instanceof WorkbenchApiError && err.status === 409) {
        setStatusBanner({
          kind: 'warning',
          text: `Cannot revoke grants for ${serverId} while a check is in flight (409 conflict).`,
        });
      } else {
        reportError(err, `Failed to revoke grants for ${serverId}`);
      }
    } finally {
      setRevokingKey(null);
    }
  };

  const handleRevokeToolGrant = async (serverId: string, normalizedToolName: string) => {
    if (!client) return;
    setRevokingKey(`tool:${serverId}:${normalizedToolName}`);
    setStatusBanner(null);
    try {
      await client.revokeMcpToolGrant(serverId, normalizedToolName);
      await reloadServers();
      const refreshed = await client.listMcpGrants(serverId);
      setGrants(refreshed.items);
      setStatusBanner({
        kind: 'info',
        text: `Revoked grant ${normalizedToolName}.`,
      });
    } catch (err) {
      if (err instanceof WorkbenchApiError && err.status === 409) {
        setStatusBanner({
          kind: 'warning',
          text: `Cannot revoke ${normalizedToolName} while a check is in flight (409 conflict).`,
        });
      } else {
        reportError(err, `Failed to revoke grant ${normalizedToolName}`);
      }
    } finally {
      setRevokingKey(null);
    }
  };

  return (
    <div data-testid="mcp-panel" className="space-y-3 p-3 text-xs">
      <div className="space-y-1.5">
        <div
          className={`flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-[11px] ${
            capabilities?.features.mcp_write
              ? 'border-emerald-200 bg-emerald-50 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200'
              : 'border-slate-200 bg-slate-50 text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-400'
          }`}
        >
          <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
          <span>
            Stdio Write (Docker):{' '}
            {capabilities?.features.mcp_write ? 'Ready' : 'Readonly / Inactive'}
          </span>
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
            Remote Write (HTTP/SSE):{' '}
            {capabilities?.features.mcp_remote_write ? 'Ready' : 'Readonly / Inactive'}
          </span>
        </div>
      </div>

      <p className="rounded border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-[10px] text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-400">
        Operator boundary: MCP server configs (<code>.zen-agent/mcp/*.toml</code>) and trust
        policies remain managed via local CLI / filesystem.
      </p>

      {statusBanner && (
        <div
          data-testid="mcp-status-banner"
          className={`rounded-md border px-2.5 py-1.5 text-[11px] ${
            statusBanner.kind === 'warning'
              ? 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950/60 dark:text-amber-200'
              : 'border-sky-200 bg-sky-50 text-sky-900 dark:border-sky-800 dark:bg-sky-950/60 dark:text-sky-200'
          }`}
        >
          {statusBanner.text}
        </div>
      )}

      {lastCheck && (
        <div className="rounded border border-slate-200 bg-white px-2.5 py-1.5 text-[10px] text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300">
          Last check ({lastCheck.serverId}): <span className="font-mono">{lastCheck.summary.runtime_state}</span>{' '}
          · reason <span className="font-mono">{lastCheck.summary.reason_code}</span> · active grants:{' '}
          {lastCheck.summary.active_mutation_grant_count}
        </div>
      )}

      <section className="space-y-1.5">
        <h3 className="flex items-center gap-1.5 font-semibold text-slate-700 dark:text-slate-200">
          <Plug className="h-3.5 w-3.5" />
          <span>MCP Servers ({servers.length})</span>
        </h3>
        {servers.length === 0 && (
          <p className="text-[11px] text-slate-400">No MCP servers configured.</p>
        )}
        {servers.map((srv) => {
          const isChecking = Boolean(checkingServerIds[srv.server_id]);
          const isRevokingAll = revokingKey === `all:${srv.server_id}`;
          const scopeTarget =
            srv.transport === 'stdio' ? srv.mutation_scope : srv.network_scope ?? srv.mutation_scope;
          return (
            <div
              key={srv.server_id}
              data-testid={`mcp-server-${srv.server_id}`}
              className="rounded border border-slate-200 p-2 space-y-1.5 dark:border-slate-700"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-[11px] font-medium text-slate-900 dark:text-slate-100">
                  {srv.display_name || srv.server_id}
                </span>
                <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] dark:bg-slate-800 dark:text-slate-300">
                  {srv.runtime_state}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                <span className="rounded bg-slate-100 px-1.5 py-0.5 dark:bg-slate-800 dark:text-slate-300">{srv.transport}</span>
                {srv.mutation_risk_class && (
                  <span className="rounded bg-purple-100 px-1.5 py-0.5 font-mono text-purple-900 dark:bg-purple-950/60 dark:text-purple-200">
                    {srv.mutation_risk_class}
                  </span>
                )}
                {srv.grant_status && (
                  <span className="rounded bg-sky-100 px-1.5 py-0.5 text-sky-900 dark:bg-sky-950/60 dark:text-sky-200">
                    grant:{srv.grant_status} ({srv.active_mutation_grant_count ?? 0})
                  </span>
                )}
                {srv.descriptor_hint_conflicts.length > 0 && (
                  <span className="inline-flex items-center gap-0.5 rounded bg-amber-100 px-1.5 py-0.5 text-amber-900 dark:bg-amber-950/60 dark:text-amber-200">
                    <AlertTriangle className="h-3 w-3" />
                    <span>
                      {srv.descriptor_hint_conflicts.length} conflict(s):{' '}
                      {srv.descriptor_hint_conflicts.join(', ')}
                    </span>
                  </span>
                )}
              </div>
              {scopeTarget && (
                <p className="font-mono text-[10px] text-slate-500 dark:text-slate-400">scope: {scopeTarget}</p>
              )}
              <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                <button
                  type="button"
                  onClick={() => void loadGrants(srv.server_id)}
                  className="rounded border border-slate-300 bg-white px-2 py-0.5 text-[10px] hover:bg-slate-50 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                >
                  Inspect Grants
                </button>
                {controlsEnabled && (
                  <button
                    type="button"
                    disabled={isChecking}
                    onClick={() => void handleCheckServer(srv.server_id)}
                    className="inline-flex items-center gap-1 rounded border border-sky-300 bg-sky-50 px-2 py-0.5 text-[10px] font-medium text-sky-900 hover:bg-sky-100 disabled:opacity-50 dark:border-sky-800 dark:bg-sky-950/60 dark:text-sky-200"
                  >
                    <RefreshCw className="h-3 w-3" />
                    <span>{isChecking ? 'Checking...' : 'Check / Refresh'}</span>
                  </button>
                )}
                {controlsEnabled && !srv.read_only && confirmRevokeAllId !== srv.server_id && (
                  <button
                    type="button"
                    disabled={isRevokingAll}
                    onClick={() => setConfirmRevokeAllId(srv.server_id)}
                    className="inline-flex items-center gap-1 rounded border border-rose-300 bg-white px-2 py-0.5 text-[10px] text-rose-700 hover:bg-rose-50 disabled:opacity-50 dark:border-rose-800 dark:bg-slate-900 dark:text-rose-300"
                  >
                    <Trash2 className="h-3 w-3" />
                    <span>Revoke All Grants</span>
                  </button>
                )}
              </div>
              {controlsEnabled && confirmRevokeAllId === srv.server_id && (
                <div className="flex flex-wrap items-center gap-1.5 rounded border border-rose-200 bg-rose-50 px-2 py-1 text-[10px] text-rose-900 dark:border-rose-800 dark:bg-rose-950/60 dark:text-rose-200">
                  <span>Revoke all persisted mutation grants for {srv.server_id}?</span>
                  <button
                    type="button"
                    disabled={isRevokingAll}
                    onClick={() => void handleRevokeAllGrants(srv.server_id)}
                    className="rounded bg-rose-600 px-2 py-0.5 font-medium text-white hover:bg-rose-700 disabled:opacity-50"
                  >
                    Confirm Revoke All
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmRevokeAllId(null)}
                    className="rounded border border-slate-300 bg-white px-2 py-0.5 text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200"
                  >
                    Cancel
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </section>

      {selectedServerId && (
        <section className="space-y-1.5">
          <h3 className="font-semibold text-slate-700 dark:text-slate-200">
            Grants for <span className="font-mono">{selectedServerId}</span> ({grants.length})
          </h3>
          {loadingGrants && (
            <p className="text-[11px] text-slate-400">Loading grants...</p>
          )}
          {!loadingGrants && grants.length === 0 && (
            <p className="text-[11px] text-slate-400">No tool grants recorded for this server.</p>
          )}
          {grants.map((g, idx) => {
            const isRevoking =
              revokingKey === `tool:${selectedServerId}:${g.normalized_tool_name}`;
            return (
              <div
                key={`${g.normalized_tool_name}-${idx}`}
                className="rounded border border-slate-200 bg-slate-50 p-2 space-y-1 dark:border-slate-700 dark:bg-slate-900"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-[11px] font-medium">
                    {g.normalized_tool_name}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <span
                      className={`rounded px-1.5 py-0.5 text-[10px] ${
                        g.is_active
                          ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                          : 'bg-slate-200 text-slate-600 dark:bg-slate-800 dark:text-slate-400'
                      }`}
                    >
                      {g.is_active ? 'active' : 'inactive'}
                    </span>
                    {controlsEnabled && (
                      <button
                        type="button"
                        disabled={isRevoking}
                        onClick={() =>
                          void handleRevokeToolGrant(selectedServerId, g.normalized_tool_name)
                        }
                        className="rounded border border-rose-300 bg-white px-1.5 py-0.5 text-[10px] text-rose-700 hover:bg-rose-50 disabled:opacity-50 dark:border-rose-800 dark:bg-slate-900 dark:text-rose-300"
                      >
                        Revoke
                      </button>
                    )}
                  </div>
                </div>
                <p className="font-mono text-[10px] text-slate-500 dark:text-slate-400">
                  risk: {g.risk_class}
                  {g.workspace_scope ? ` · workspace: ${g.workspace_scope}` : ''}
                  {g.network_scope && g.network_scope !== 'none'
                    ? ` · origin: ${g.network_scope}`
                    : ''}
                </p>
              </div>
            );
          })}
        </section>
      )}
    </div>
  );
}
