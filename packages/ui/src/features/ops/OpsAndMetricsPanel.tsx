import { useEffect, useState } from 'react';
import { BarChart3, Shield, Trash2 } from 'lucide-react';
import type { OpsMetricsResponse, RememberedApprovalItem } from '@zen-agent/workbench-sdk';
import { useWorkbenchStore } from '../../store/workbenchStore.js';
import { MemoryPanel } from '../memory/MemoryPanel.js';

export interface OpsAndMetricsPanelProps {
  defaultExternalScope?: string;
}

/**
 * Combined Memory Governance + Remembered Approvals + ExecPolicy + lightweight
 * CSS/SVG `zen.ops.metrics/v1` telemetry dashboard (zero heavy charting deps).
 */
export function OpsAndMetricsPanel({ defaultExternalScope }: OpsAndMetricsPanelProps) {
  const client = useWorkbenchStore((s) => s.client);
  const reportError = useWorkbenchStore((s) => s.reportError);

  const [remembered, setRemembered] = useState<RememberedApprovalItem[]>([]);
  const [execpolicy, setExecpolicy] = useState<Record<string, unknown> | null>(null);
  const [metrics, setMetrics] = useState<OpsMetricsResponse | null>(null);

  const refreshOps = async () => {
    if (!client) return;
    const [rem, ep, met] = await Promise.allSettled([
      client.listRememberedApprovals(),
      client.getOpsExecpolicy(),
      client.getOpsMetrics(),
    ]);
    if (rem.status === 'fulfilled') setRemembered(rem.value.items);
    else reportError(rem.reason, 'Failed to load remembered approvals');

    if (ep.status === 'fulfilled') setExecpolicy(ep.value);
    else reportError(ep.reason, 'Failed to load execpolicy');

    if (met.status === 'fulfilled') setMetrics(met.value);
    else reportError(met.reason, 'Failed to load ops metrics');
  };

  useEffect(() => {
    void refreshOps();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client]);

  const handleRevoke = async (id: string) => {
    if (!client) return;
    try {
      await client.revokeRememberedApproval(id);
      await refreshOps();
    } catch (err) {
      reportError(err, 'Failed to revoke remembered approval');
    }
  };

  const humanInteraction =
    metrics?.human_interaction && typeof metrics.human_interaction === 'object'
      ? (metrics.human_interaction as Record<string, unknown>)
      : null;
  const autonomy =
    metrics?.autonomy && typeof metrics.autonomy === 'object'
      ? (metrics.autonomy as Record<string, unknown>)
      : null;
  const llmUsage =
    metrics?.llm_usage && typeof metrics.llm_usage === 'object'
      ? (metrics.llm_usage as Record<string, unknown>)
      : null;
  const managedPrograms =
    metrics?.managed_programs && typeof metrics.managed_programs === 'object'
      ? (metrics.managed_programs as Record<string, unknown>)
      : null;

  const approvalWaitP50 = humanInteraction?.approval_wait_ms_p50 ?? 0;
  const approvalWaitMax = humanInteraction?.approval_wait_ms_max ?? 0;
  const autonomyMs = autonomy?.max_continuous_autonomous_ms ?? 0;

  const pauseReasonsObj =
    autonomy?.pause_reasons && typeof autonomy.pause_reasons === 'object' && !Array.isArray(autonomy.pause_reasons)
      ? Object.entries(autonomy.pause_reasons as Record<string, unknown>)
      : [];
  const bySkillVersion = Array.isArray(metrics?.by_skill_version)
    ? (metrics.by_skill_version as Array<{
        skill_name?: string;
        skill_version?: string;
        model?: string;
        task_count?: number;
        total_tokens?: number;
      }>)
    : [];

  const tokensByModel = Array.isArray(llmUsage?.by_provider_model)
    ? (llmUsage.by_provider_model as Array<{
        provider?: string;
        model?: string;
        total_tokens?: number;
      }>)
    : [];
  const maxTokens = Math.max(
    1,
    ...tokensByModel.map((row) => (typeof row.total_tokens === 'number' ? row.total_tokens : 0))
  );

  return (
    <div data-testid="ops-metrics-panel" className="space-y-4 p-3 text-xs">
      <MemoryPanel defaultExternalScope={defaultExternalScope} />

      <section className="space-y-2 border-t border-slate-200 pt-3 dark:border-slate-700">
        <h3 className="flex items-center gap-1.5 font-semibold text-slate-700 dark:text-slate-200">
          <BarChart3 className="h-3.5 w-3.5" />
          <span>Telemetry (zen.ops.metrics/v1)</span>
        </h3>
        {metrics ? (
          <div data-testid="ops-metrics-dashboard" className="space-y-2 rounded border border-slate-200 bg-slate-50 p-2.5 dark:border-slate-700 dark:bg-slate-900/70">
            <div className="grid grid-cols-2 gap-2 text-[11px]">
              <div className="rounded bg-white p-2 border border-slate-200 dark:border-slate-700 dark:bg-slate-900">
                <div className="text-[10px] text-slate-500 dark:text-slate-400">Approval Wait p50 / max</div>
                <div className="font-mono font-semibold text-slate-900 dark:text-slate-100">
                  {String(approvalWaitP50)}ms / {String(approvalWaitMax)}ms
                </div>
              </div>
              <div className="rounded bg-white p-2 border border-slate-200 dark:border-slate-700 dark:bg-slate-900">
                <div className="text-[10px] text-slate-500 dark:text-slate-400">Autonomy Duration</div>
                <div className="font-mono font-semibold text-slate-900 dark:text-slate-100">
                  {String(autonomyMs)}ms
                </div>
              </div>
            </div>

            {tokensByModel.length > 0 && (
              <div className="space-y-1">
                <div className="text-[10px] font-medium text-slate-600 dark:text-slate-300">Token Usage by Model</div>
                {tokensByModel.map((row, idx) => {
                  const total = typeof row.total_tokens === 'number' ? row.total_tokens : 0;
                  const pct = Math.max(4, Math.round((total / maxTokens) * 100));
                  return (
                    <div key={`${row.model ?? 'model'}-${idx}`} className="space-y-0.5">
                      <div className="flex justify-between font-mono text-[10px]">
                        <span>{row.model ?? 'unknown'}</span>
                        <span>{total.toLocaleString()}</span>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded bg-slate-200 dark:bg-slate-700">
                        <div className="h-full bg-slate-900 dark:bg-slate-100" style={{ width: `${pct}%` }} />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {managedPrograms && (
              <div className="rounded border border-slate-200 bg-white p-2 text-[10px] dark:border-slate-700 dark:bg-slate-900">
                <div className="font-medium text-slate-600 dark:text-slate-300">Managed Programs</div>
                <div className="mt-0.5 flex flex-wrap gap-2 font-mono text-slate-800 dark:text-slate-200">
                  <span>runs:{String(managedPrograms.runs_total ?? 0)}</span>
                  <span>recovered:{String(managedPrograms.recovered ?? 0)}</span>
                  <span>unknown:{String(managedPrograms.outcome_unknown ?? 0)}</span>
                </div>
              </div>
            )}

            {pauseReasonsObj.length > 0 && (
              <div className="rounded border border-slate-200 bg-white p-2 text-[10px] dark:border-slate-700 dark:bg-slate-900">
                <div className="font-medium text-slate-600 dark:text-slate-300">Pause Reasons</div>
                <div className="mt-0.5 flex flex-wrap gap-1.5 font-mono text-slate-800 dark:text-slate-200">
                  {pauseReasonsObj.map(([reason, count]) => (
                    <span key={reason} className="rounded bg-slate-100 px-1.5 py-0.5 dark:bg-slate-800">
                      {reason}: {String(count)}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {bySkillVersion.length > 0 && (
              <div className="rounded border border-slate-200 bg-white p-2 text-[10px] space-y-1 dark:border-slate-700 dark:bg-slate-900">
                <div className="font-medium text-slate-600 dark:text-slate-300">Skill Version Attribution</div>
                {bySkillVersion.map((row, idx) => (
                  <div
                    key={`${row.skill_name ?? 'skill'}-${idx}`}
                    className="flex items-center justify-between font-mono text-slate-800 dark:text-slate-200"
                  >
                    <span className="truncate">
                      {row.skill_name ?? 'unknown'}
                      {row.skill_version ? `@${row.skill_version}` : ''}
                    </span>
                    <span>{Number(row.total_tokens ?? 0).toLocaleString()} tok</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : (
          <p className="text-[11px] text-slate-400">Metrics unavailable.</p>
        )}
      </section>

      <section className="space-y-1.5 border-t border-slate-200 pt-3 dark:border-slate-700">
        <h3 className="flex items-center gap-1.5 font-semibold text-slate-700 dark:text-slate-200">
          <Shield className="h-3.5 w-3.5" />
          <span>Remembered Approvals ({remembered.length})</span>
        </h3>
        {remembered.length === 0 && (
          <p className="text-[11px] text-slate-400">No remembered approvals.</p>
        )}
        {remembered.map((item) => (
          <div
            key={item.remembered_approval_id}
            className="flex items-center justify-between gap-2 rounded border border-slate-200 p-2 dark:border-slate-700"
          >
            <div className="min-w-0">
              <p className="truncate font-mono text-[11px]">{item.pattern_key}</p>
              <p className="text-[10px] text-slate-500 dark:text-slate-400">{item.decision}</p>
            </div>
            <button
              type="button"
              onClick={() => void handleRevoke(item.remembered_approval_id)}
              className="inline-flex items-center gap-1 rounded border border-rose-300 px-2 py-0.5 text-[10px] text-rose-700 hover:bg-rose-50 dark:border-rose-800 dark:text-rose-300 dark:hover:bg-rose-950/60"
            >
              <Trash2 className="h-3 w-3" />
              <span>Revoke</span>
            </button>
          </div>
        ))}
      </section>

      {execpolicy && (
        <section className="space-y-1 border-t border-slate-200 pt-3 dark:border-slate-700">
          <h3 className="font-semibold text-slate-700 dark:text-slate-200">Read-Only Shell ExecPolicy</h3>
          <p className="font-mono text-[10px] text-slate-500 dark:text-slate-400">
            digest: {String(execpolicy.execpolicy_digest ?? 'n/a')}
          </p>
        </section>
      )}
    </div>
  );
}
