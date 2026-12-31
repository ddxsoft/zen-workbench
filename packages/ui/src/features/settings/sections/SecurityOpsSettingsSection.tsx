import { useCallback, useEffect, useState } from 'react';
import { Shield, ShieldCheck, Trash2 } from 'lucide-react';
import type { RememberedApprovalItem, WorkbenchFeatureFlags } from '@zen-agent/workbench-sdk';
import { useWorkbenchStore } from '../../../store/workbenchStore.js';
import { CapabilityBadge } from '../components/CapabilityBadge.js';

const CAPABILITY_ROWS: Array<{ key: keyof WorkbenchFeatureFlags; label: string }> = [
  { key: 'provider_control', label: 'Provider / Model Switching' },
  { key: 'mcp_controls', label: 'MCP Check & Grant Revocation' },
  { key: 'mcp_write', label: 'MCP Stdio Write (Docker)' },
  { key: 'mcp_remote_write', label: 'MCP Remote Write (HTTP/SSE)' },
  { key: 'workspace_files', label: 'Read-only Workspace Files' },
  { key: 'memories', label: 'Scoped Memory' },
  { key: 'skill_stages', label: 'Skill Stages' },
  { key: 'plan_mode', label: 'Plan Mode' },
  { key: 'sse_events', label: 'SSE Event Stream' },
  { key: 'shell_async', label: 'Async Shell Runs' },
  { key: 'fixed_program', label: 'Managed Programs' },
  { key: 'execpolicy', label: 'ExecPolicy Digest' },
  { key: 'output_artifacts', label: 'Output Artifacts' },
  { key: 'provider_config_write', label: 'Provider Profile Write (Draft API)' },
  { key: 'web_search_config', label: 'Web Search Config (Draft API)' },
  { key: 'zenkb_config', label: 'ZenKB Service Config (Draft API)' },
  { key: 'skills_config_write', label: 'Skills Config Write (Draft API)' },
  { key: 'mcp_config_write', label: 'MCP Server Config Write (Draft API)' },
];

export function SecurityOpsSettingsSection() {
  const client = useWorkbenchStore((s) => s.client);
  const capabilities = useWorkbenchStore((s) => s.capabilities);
  const reportError = useWorkbenchStore((s) => s.reportError);

  const [remembered, setRemembered] = useState<RememberedApprovalItem[]>([]);
  const [execpolicy, setExecpolicy] = useState<Record<string, unknown> | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!client) return;
    const [rem, ep] = await Promise.allSettled([
      client.listRememberedApprovals(),
      client.getOpsExecpolicy(),
    ]);
    if (rem.status === 'fulfilled') setRemembered(rem.value.items);
    if (ep.status === 'fulfilled') setExecpolicy(ep.value);
  }, [client]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const handleRevoke = async (id: string) => {
    if (!client) return;
    setRevokingId(id);
    try {
      await client.revokeRememberedApproval(id);
      await refresh();
    } catch (err) {
      reportError(err, 'Failed to revoke remembered approval');
    } finally {
      setRevokingId(null);
    }
  };

  return (
    <div data-testid="settings-section-security" className="space-y-5 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-slate-600 dark:text-slate-400">
          Review remembered approvals, read-only ExecPolicy digest, and connected engine
          capabilities.
        </p>
        <CapabilityBadge enabled liveLabel="Live" />
      </div>

      <section className="space-y-2">
        <h3 className="flex items-center gap-1.5 font-semibold text-slate-800 dark:text-slate-100">
          <Shield className="h-3.5 w-3.5" />
          <span>Remembered Approvals ({remembered.length})</span>
        </h3>
        {remembered.length === 0 ? (
          <p className="rounded-lg border border-slate-200 bg-white p-3 text-[11px] text-slate-400 dark:border-slate-700 dark:bg-slate-900">
            No remembered approvals.
          </p>
        ) : (
          <div className="space-y-1.5">
            {remembered.map((item) => (
              <div
                key={item.remembered_approval_id}
                className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white p-2.5 dark:border-slate-700 dark:bg-slate-900"
              >
                <div className="min-w-0">
                  <p className="truncate font-mono text-[11px] font-medium text-slate-900 dark:text-slate-100">
                    {item.pattern_key}
                  </p>
                  <p className="text-[10px] text-slate-500 dark:text-slate-400">{item.decision}</p>
                </div>
                <button
                  type="button"
                  disabled={revokingId === item.remembered_approval_id}
                  onClick={() => void handleRevoke(item.remembered_approval_id)}
                  className="inline-flex items-center gap-1 rounded border border-rose-300 bg-white px-2 py-0.5 text-[10px] text-rose-700 hover:bg-rose-50 disabled:opacity-50 dark:border-rose-800 dark:bg-slate-900 dark:text-rose-300 dark:hover:bg-rose-950/50"
                >
                  <Trash2 className="h-3 w-3" />
                  <span>Revoke</span>
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="space-y-1.5 rounded-lg border border-slate-200 bg-slate-50 p-3 dark:border-slate-700 dark:bg-slate-900/70">
        <h3 className="font-semibold text-slate-800 dark:text-slate-100">
          Read-Only Shell ExecPolicy
        </h3>
        <p className="font-mono text-[11px] text-slate-600 dark:text-slate-300">
          digest: {String(execpolicy?.execpolicy_digest ?? 'n/a')}
        </p>
        {capabilities && (
          <p className="font-mono text-[10px] text-slate-500 dark:text-slate-400">
            workspace_id: {capabilities.workspace_id} · schema: {capabilities.schema_version}
          </p>
        )}
      </section>

      <section className="space-y-2">
        <h3 className="flex items-center gap-1.5 font-semibold text-slate-800 dark:text-slate-100">
          <ShieldCheck className="h-3.5 w-3.5" />
          <span>Engine Capability Matrix</span>
        </h3>
        <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
          {CAPABILITY_ROWS.map((row) => {
            const enabled = Boolean(capabilities?.features[row.key]);
            return (
              <div
                key={row.key}
                className="flex items-center justify-between gap-2 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 dark:border-slate-700 dark:bg-slate-900"
              >
                <div className="min-w-0">
                  <div className="truncate text-[11px] font-medium text-slate-800 dark:text-slate-100">
                    {row.label}
                  </div>
                  <div className="truncate font-mono text-[10px] text-slate-500 dark:text-slate-400">
                    {row.key}
                  </div>
                </div>
                <span
                  className={`shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-medium ${
                    enabled
                      ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                      : 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400'
                  }`}
                >
                  {enabled ? 'ON' : 'OFF'}
                </span>
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}
