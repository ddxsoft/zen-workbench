import { useState } from 'react';
import { Check, FileCheck2, HelpCircle, RotateCcw } from 'lucide-react';
import {
  WorkbenchApiError,
  type InteractionDecision,
  type PendingInteractionResponse,
} from '@zen-agent/workbench-sdk';
import { SafeMarkdown } from '../../security/SafeMarkdown.js';
import { useWorkbenchStore } from '../../store/workbenchStore.js';

export interface InteractionCardProps {
  sessionId: string;
  pending: PendingInteractionResponse | null;
}

export function InteractionCard({ sessionId, pending }: InteractionCardProps) {
  const client = useWorkbenchStore((s) => s.client);
  const refreshActiveSession = useWorkbenchStore((s) => s.refreshActiveSession);
  const reportError = useWorkbenchStore((s) => s.reportError);
  const [answer, setAnswer] = useState('');
  const [feedback, setFeedback] = useState('');
  const [busy, setBusy] = useState(false);
  const [conflictNotice, setConflictNotice] = useState<string | null>(null);

  const interaction = pending?.interaction as Record<string, unknown> | null | undefined;
  if (!interaction || typeof interaction.interaction_id !== 'string') {
    return null;
  }

  const interactionId = interaction.interaction_id;
  const revision = typeof interaction.revision === 'number' ? interaction.revision : 0;
  const kind = typeof interaction.kind === 'string' ? interaction.kind : 'question';
  const payload =
    interaction.payload && typeof interaction.payload === 'object'
      ? (interaction.payload as Record<string, unknown>)
      : interaction;

  const resolve = async (decision: InteractionDecision) => {
    if (!client) return;
    setBusy(true);
    setConflictNotice(null);
    try {
      await client.resolveInteraction(sessionId, interactionId, { revision, decision });
      setAnswer('');
      setFeedback('');
      await refreshActiveSession();
    } catch (err) {
      if (err instanceof WorkbenchApiError && err.status === 409) {
        setConflictNotice('Interaction state changed (409). Refreshed latest snapshot.');
        await refreshActiveSession();
      } else {
        reportError(err, 'Failed to resolve interaction');
      }
    } finally {
      setBusy(false);
    }
  };

  if (kind === 'plan_review') {
    const planId = typeof payload.plan_id === 'string' ? payload.plan_id : interactionId;
    const planRevision = typeof payload.plan_revision === 'number' ? payload.plan_revision : revision;
    const digest = typeof payload.digest === 'string' ? payload.digest : '';
    const markdown = typeof payload.markdown === 'string' ? payload.markdown : '';

    return (
      <div
        data-testid="plan-review-card"
        className="rounded-lg border border-indigo-300 bg-indigo-50/70 p-3 text-xs text-slate-900 space-y-2 dark:border-indigo-800 dark:bg-indigo-950/40 dark:text-slate-100"
      >
        {conflictNotice && (
          <div className="rounded border border-amber-300 bg-amber-50 px-2 py-1 text-[11px] text-amber-900 dark:border-amber-800 dark:bg-amber-950/60 dark:text-amber-200">
            {conflictNotice}
          </div>
        )}
        <div className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-1.5 font-semibold text-indigo-950 dark:text-indigo-200">
            <FileCheck2 className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
            <span>Plan Review</span>
          </span>
          <span className="font-mono text-[10px] text-indigo-800 dark:text-indigo-300">rev {planRevision}</span>
        </div>

        <div className="max-h-52 overflow-y-auto rounded border border-indigo-200 bg-white p-2.5 dark:border-indigo-800 dark:bg-slate-900">
          <SafeMarkdown content={markdown} />
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              void resolve({
                kind: 'approve_plan',
                plan_id: planId,
                plan_revision: planRevision,
                digest,
              })
            }
            className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-3 py-1 text-[11px] font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
          >
            <Check className="h-3 w-3" />
            <span>Approve Plan</span>
          </button>
          <input
            type="text"
            value={feedback}
            onChange={(e) => setFeedback(e.target.value)}
            placeholder="Feedback to return plan..."
            className="flex-1 rounded-md border border-indigo-300 bg-white px-2.5 py-1 text-xs focus:border-indigo-600 focus:outline-none dark:border-indigo-700 dark:bg-slate-900 dark:text-slate-100"
          />
          <button
            type="button"
            disabled={busy || !feedback.trim()}
            onClick={() =>
              void resolve({
                kind: 'return_plan',
                plan_id: planId,
                plan_revision: planRevision,
                digest,
                feedback: feedback.trim(),
              })
            }
            className="inline-flex items-center gap-1 rounded-md border border-amber-300 bg-amber-50 px-2.5 py-1 text-[11px] font-medium text-amber-900 hover:bg-amber-100 disabled:opacity-50 dark:border-amber-700 dark:bg-amber-950/60 dark:text-amber-200"
          >
            <RotateCcw className="h-3 w-3" />
            <span>Return Plan</span>
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void resolve({ kind: 'cancel_interaction' })}
            className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-[11px] text-slate-600 hover:bg-slate-50 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700"
          >
            Cancel
          </button>
        </div>
      </div>
    );
  }

  const promptText =
    typeof payload.question === 'string'
      ? payload.question
      : typeof payload.prompt === 'string'
        ? payload.prompt
        : 'Interactive input requested';
  const options = Array.isArray(payload.options)
    ? (payload.options as Array<{ id?: string; option_id?: string; label?: string }>)
    : [];
  const allowFreeText =
    options.length === 0 || payload.allow_free_text !== false;

  return (
    <div
      data-testid="interaction-card"
      className="rounded-lg border border-sky-300 bg-sky-50/70 p-3 text-xs text-slate-900 dark:border-sky-800 dark:bg-sky-950/40 dark:text-slate-100"
    >
      {conflictNotice && (
        <div className="mb-2 rounded border border-amber-300 bg-amber-50 px-2 py-1 text-[11px] text-amber-900 dark:border-amber-800 dark:bg-amber-950/60 dark:text-amber-200">
          {conflictNotice}
        </div>
      )}
      <div className="flex items-center gap-1.5 font-semibold text-sky-950 dark:text-sky-200">
        <HelpCircle className="h-4 w-4 text-sky-600 dark:text-sky-400" />
        <span>Interaction Pending</span>
      </div>
      <p className="mt-1 text-slate-800 dark:text-slate-200">{promptText}</p>

      {options.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {options.map((opt, idx) => {
            const optId = opt.id ?? opt.option_id ?? String(idx);
            return (
              <button
                key={optId}
                type="button"
                disabled={busy}
                onClick={() => void resolve({ kind: 'choose_option', option_id: optId })}
                className="rounded-md border border-sky-300 bg-white px-2.5 py-1 text-[11px] font-medium text-sky-900 hover:bg-sky-100 disabled:opacity-50 dark:border-sky-700 dark:bg-slate-900 dark:text-sky-200 dark:hover:bg-sky-900/50"
              >
                {opt.label ?? optId}
              </button>
            );
          })}
        </div>
      )}

      {allowFreeText && (
        <div className="mt-2 flex gap-1.5">
          <input
            type="text"
            value={answer}
            onChange={(e) => setAnswer(e.target.value)}
            placeholder="Type answer..."
            className="flex-1 rounded-md border border-sky-300 bg-white px-2.5 py-1 text-xs focus:border-sky-600 focus:outline-none dark:border-sky-700 dark:bg-slate-900 dark:text-slate-100"
          />
          <button
            type="button"
            disabled={busy || !answer.trim()}
            onClick={() => void resolve({ kind: 'answer_text', text: answer.trim() })}
            className="rounded-md bg-sky-600 px-3 py-1 text-[11px] font-medium text-white hover:bg-sky-700 disabled:opacity-50"
          >
            Send
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void resolve({ kind: 'cancel_interaction' })}
            className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-[11px] text-slate-600 hover:bg-slate-50 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700"
          >
            Cancel
          </button>
        </div>
      )}
    </div>
  );
}
