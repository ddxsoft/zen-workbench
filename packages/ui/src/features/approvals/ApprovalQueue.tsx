import { useState } from 'react';
import { Check, ShieldAlert, X } from 'lucide-react';
import {
  WorkbenchApiError,
  type ApprovalCard,
  type ApprovalScopeValue,
} from '@zen-agent/workbench-sdk';
import { useWorkbenchStore } from '../../store/workbenchStore.js';
import { computeEffectiveApprovalScopes, isWriteOnlyOnceApproval, webApprovalMessage } from './approvalPolicy.js';

export interface ApprovalQueueProps {
  approvals: ApprovalCard[];
  onceOnly?: boolean;
  canApprove?: boolean | ((card: ApprovalCard) => boolean);
}

export function ApprovalQueue({ approvals, onceOnly = false, canApprove = true }: ApprovalQueueProps) {
  const client = useWorkbenchStore((s) => s.client);
  const refreshActiveSession = useWorkbenchStore((s) => s.refreshActiveSession);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [conflictNotice, setConflictNotice] = useState<string | null>(null);

  if (approvals.length === 0) return null;
  const allowed = (card: ApprovalCard) => typeof canApprove === 'function' ? canApprove(card) : canApprove;

  const respond = async (
    card: ApprovalCard,
    decision: 'approve' | 'deny',
    scope?: ApprovalScopeValue
  ) => {
    if (!client || (decision === 'approve' && !allowed(card))) return;
    setBusyId(card.approval_request_id);
    setConflictNotice(null);
    const effectiveScope: ApprovalScopeValue | undefined =
      decision === 'approve'
        ? onceOnly || isWriteOnlyOnceApproval(card)
          ? 'once'
          : (scope ?? 'once')
        : undefined;
    try {
      await client.respondApproval(card.approval_request_id, {
        decision,
        approval_scope: effectiveScope,
        expected_updated_at: card.updated_at,
      });
      await refreshActiveSession();
    } catch (err) {
      if (err instanceof WorkbenchApiError && err.status === 409) {
        await refreshActiveSession();
        const state = useWorkbenchStore.getState();
        if (state.client !== client || (state.activeSessionId && state.activeSessionId !== card.session_id)) return;
        const pending = state.pendingApprovals.some((item) => item.approval_request_id === card.approval_request_id);
        const notice = webApprovalMessage(err.code, pending) ?? (card.server_id || card.mcp_risk_class
          ? 'Approval state changed or MCP grant was revoked (409).'
          : 'This approval request has changed (409).');
        // A refreshed empty queue unmounts this component. Keep the explanation visible in the session.
        if (state.activeSessionId === card.session_id && state.pendingApprovals.length === 0) {
          if (!state.bannerError) state.reportError(new Error(notice));
        } else {
          setConflictNotice(notice);
        }
      } else {
        if (onceOnly && err instanceof WorkbenchApiError && (err.status === 401 || err.status >= 500)) {
          useWorkbenchStore.getState().reportError(err);
        }
        setConflictNotice(err instanceof Error ? err.message : 'Approval action failed');
      }
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-2" data-testid="approval-queue">
      {conflictNotice && (
        <div role="status" className="rounded-md border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/60 dark:text-amber-200">
          {conflictNotice}
        </div>
      )}
      {approvals.map((card) => {
        const scopes = computeEffectiveApprovalScopes(card).filter((scope) => !onceOnly || scope === 'once');
        const isRemoteMutation = Boolean(
          card.mcp_network_scope ||
            card.mcp_risk_class === 'write_external' ||
            card.mcp_risk_class === 'vcs_mutation' ||
            card.mcp_risk_class === 'external_mutation'
        );
        const isBusy = busyId === card.approval_request_id;
        return (
          <div
            key={card.approval_request_id}
            data-testid={`approval-card-${card.approval_request_id}`}
            className="rounded-lg border border-amber-300 bg-amber-50/70 p-3 text-xs text-slate-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-slate-100"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5 font-semibold text-amber-950 dark:text-amber-200">
                <ShieldAlert className="h-4 w-4 text-amber-600 dark:text-amber-400" />
                <span>Approval Required</span>
                {card.classification && (
                  <span className="rounded bg-amber-200/80 px-1.5 py-0.5 font-mono text-[10px] dark:bg-amber-900/70 dark:text-amber-100">
                    {card.classification}
                  </span>
                )}
                {card.mcp_risk_class && (
                  <span className="rounded bg-rose-100 px-1.5 py-0.5 font-mono text-[10px] text-rose-900 dark:bg-rose-950/70 dark:text-rose-200">
                    {card.mcp_risk_class}
                  </span>
                )}
              </div>
              <span className="font-mono text-[10px] text-slate-500 dark:text-slate-400">
                {card.approval_request_id}
              </span>
            </div>

            {card.requested_action && (
              <p className="mt-1.5 font-medium text-slate-800 dark:text-slate-100">{card.requested_action}</p>
            )}
            {card.command && (
              <pre className="mt-1 overflow-x-auto rounded bg-slate-900 px-2 py-1 font-mono text-[11px] text-slate-100 dark:bg-slate-950">
                {card.command}
              </pre>
            )}
            <div className="mt-1.5 flex flex-wrap gap-2 text-[11px] text-slate-600 dark:text-slate-300">
              {card.cwd_relative && <span>cwd: {card.cwd_relative}</span>}
              {card.path && <span>path: {card.path}</span>}
              {card.server_id && <span>mcp: {card.server_id}</span>}
              {card.raw_tool_name && <span>tool: {card.raw_tool_name}</span>}
              {card.mutation_scope && <span>scope: {card.mutation_scope}</span>}
              {card.mcp_network_scope && (
                <span className="font-mono text-rose-900 dark:text-rose-300">origin: {card.mcp_network_scope}</span>
              )}
            </div>
            {isRemoteMutation && (
              <p className="mt-1.5 rounded border border-rose-200 bg-rose-50 px-2 py-1 text-[11px] text-rose-900 dark:border-rose-800 dark:bg-rose-950/60 dark:text-rose-200">
                Remote external mutation: side effects on {card.mcp_network_scope ?? 'remote origin'}{' '}
                cannot be rolled back locally.
              </p>
            )}
            {isWriteOnlyOnceApproval(card) && (
              <p className="mt-1.5 text-[11px] text-amber-900 dark:text-amber-300">
                Write / opaque-shell / MCP mutation approvals are strictly locked to Once-only.
              </p>
            )}

            <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
              {scopes.map((scope) => (
                <button
                  key={scope}
                  type="button"
                  disabled={!allowed(card) || isBusy}
                  onClick={() => void respond(card, 'approve', scope)}
                  className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
                >
                  <Check className="h-3 w-3" />
                  <span>Approve ({scope})</span>
                </button>
              ))}
              <button
                type="button"
                disabled={isBusy}
                onClick={() => void respond(card, 'deny')}
                className="inline-flex items-center gap-1 rounded-md border border-rose-300 bg-white px-2.5 py-1 text-[11px] font-medium text-rose-700 hover:bg-rose-50 disabled:opacity-50 dark:border-rose-800 dark:bg-slate-900 dark:text-rose-300 dark:hover:bg-rose-950/60"
              >
                <X className="h-3 w-3" />
                <span>Deny</span>
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
}
