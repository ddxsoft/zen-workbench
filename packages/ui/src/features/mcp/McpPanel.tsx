import { useEffect, useState } from 'react';
import { AlertTriangle, Plug, ShieldCheck } from 'lucide-react';
import type { McpServerSnapshot, McpToolGrantItem } from '@zen-agent/workbench-sdk';
import { useWorkbenchStore } from '../../store/workbenchStore.js';

export function McpPanel() {
  const client = useWorkbenchStore((s) => s.client);
  const capabilities = useWorkbenchStore((s) => s.capabilities);
  const reportError = useWorkbenchStore((s) => s.reportError);

  const [servers, setServers] = useState<McpServerSnapshot[]>([]);
  const [selectedServerId, setSelectedServerId] = useState<string | null>(null);
  const [grants, setGrants] = useState<McpToolGrantItem[]>([]);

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
    setSelectedServerId(serverId);
    try {
      const res = await client.listMcpGrants(serverId);
      setGrants(res.items);
    } catch (err) {
      reportError(err, 'Failed to load MCP grants');
    }
  };

  return (
    <div data-testid="mcp-panel" className="space-y-3 p-3 text-xs">
      <div
        className={`flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-[11px] ${
          capabilities?.features.mcp_write
            ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
            : 'border-slate-200 bg-slate-50 text-slate-600'
        }`}
      >
        <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
        <span>
          MCP Write Governance: {capabilities?.features.mcp_write ? 'Ready' : 'Readonly / Inactive'}
        </span>
      </div>

      <section className="space-y-1.5">
        <h3 className="flex items-center gap-1.5 font-semibold text-slate-700">
          <Plug className="h-3.5 w-3.5" />
          <span>MCP Servers ({servers.length})</span>
        </h3>
        {servers.length === 0 && (
          <p className="text-[11px] text-slate-400">No MCP servers configured.</p>
        )}
        {servers.map((srv) => (
          <div key={srv.server_id} className="rounded border border-slate-200 p-2 space-y-1">
            <div className="flex items-center justify-between gap-2">
              <span className="font-mono text-[11px] font-medium text-slate-900">
                {srv.display_name || srv.server_id}
              </span>
              <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px]">
                {srv.runtime_state}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
              <span className="rounded bg-slate-100 px-1.5 py-0.5">{srv.transport}</span>
              {srv.grant_status && (
                <span className="rounded bg-sky-100 px-1.5 py-0.5 text-sky-900">
                  grant:{srv.grant_status}
                </span>
              )}
              {srv.descriptor_hint_conflicts.length > 0 && (
                <span className="inline-flex items-center gap-0.5 rounded bg-amber-100 px-1.5 py-0.5 text-amber-900">
                  <AlertTriangle className="h-3 w-3" />
                  <span>{srv.descriptor_hint_conflicts.length} conflict(s)</span>
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={() => void loadGrants(srv.server_id)}
              className="rounded border border-slate-300 bg-white px-2 py-0.5 text-[10px] hover:bg-slate-50"
            >
              Inspect Grants
            </button>
          </div>
        ))}
      </section>

      {selectedServerId && (
        <section className="space-y-1.5">
          <h3 className="font-semibold text-slate-700">
            Grants for <span className="font-mono">{selectedServerId}</span> ({grants.length})
          </h3>
          {grants.length === 0 && (
            <p className="text-[11px] text-slate-400">No tool grants recorded for this server.</p>
          )}
          {grants.map((g, idx) => (
            <div
              key={`${g.normalized_tool_name}-${idx}`}
              className="rounded border border-slate-200 bg-slate-50 p-2 space-y-0.5"
            >
              <div className="flex items-center justify-between">
                <span className="font-mono text-[11px] font-medium">{g.normalized_tool_name}</span>
                <span
                  className={`rounded px-1.5 py-0.5 text-[10px] ${
                    g.is_active
                      ? 'bg-emerald-100 text-emerald-800'
                      : 'bg-slate-200 text-slate-600'
                  }`}
                >
                  {g.is_active ? 'active' : 'inactive'}
                </span>
              </div>
              <p className="font-mono text-[10px] text-slate-500">
                risk: {g.risk_class}
                {g.workspace_scope ? ` · scope: ${g.workspace_scope}` : ''}
              </p>
            </div>
          ))}
        </section>
      )}
    </div>
  );
}
