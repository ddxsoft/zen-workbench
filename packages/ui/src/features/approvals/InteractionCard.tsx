import { useState } from 'react';
import { HelpCircle } from 'lucide-react';
import {
  WorkbenchApiError,
  type InteractionDecision,
  type PendingInteractionResponse,
} from '@zen-agent/workbench-sdk';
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
  const [busy, setBusy] = useState(false);
  const [conflictNotice, setConflictNotice] = useState<string | null>(null);

  const interaction = pending?.interaction as Record<string, unknown> | null | undefined;
  if (!interaction || typeof interaction.interaction_id !== 'string') {
    return null;
  }

  const interactionId = interaction.interaction_id;
  const revision = typeof interaction.revision === 'number' ? interaction.revision : 0;
  const promptText =
    typeof interaction.prompt === 'string'
      ? interaction.prompt
      : typeof interaction.question === 'string'
        ? interaction.question
        : 'Interactive input requested';
  const options = Array.isArray(interaction.options)
    ? (interaction.options as Array<{ id?: string; option_id?: string; label?: string }>)
    : [];

  const resolve = async (decision: InteractionDecision) => {
    if (!client) return;
    setBusy(true);
    setConflictNotice(null);
    try {
      await client.resolveInteraction(sessionId, interactionId, { revision, decision });
      setAnswer('');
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

  return (
    <div
      data-testid="interaction-card"
      className="rounded-lg border border-sky-300 bg-sky-50/70 p-3 text-xs text-slate-900"
    >
      {conflictNotice && (
        <div className="mb-2 rounded border border-amber-300 bg-amber-50 px-2 py-1 text-[11px] text-amber-900">
          {conflictNotice}
        </div>
      )}
      <div className="flex items-center gap-1.5 font-semibold text-sky-950">
        <HelpCircle className="h-4 w-4 text-sky-600" />
        <span>Interaction Pending</span>
      </div>
      <p className="mt-1 text-slate-800">{promptText}</p>

      {options.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {options.map((opt, idx) => {
            const optId = opt.option_id ?? opt.id ?? String(idx);
            return (
              <button
                key={optId}
                type="button"
                disabled={busy}
                onClick={() => void resolve({ kind: 'choose_option', option_id: optId })}
                className="rounded-md border border-sky-300 bg-white px-2.5 py-1 text-[11px] font-medium text-sky-900 hover:bg-sky-100 disabled:opacity-50"
              >
                {opt.label ?? optId}
              </button>
            );
          })}
        </div>
      )}

      <div className="mt-2 flex gap-1.5">
        <input
          type="text"
          value={answer}
          onChange={(e) => setAnswer(e.target.value)}
          placeholder="Type answer..."
          className="flex-1 rounded-md border border-sky-300 bg-white px-2.5 py-1 text-xs focus:border-sky-600 focus:outline-none"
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
          className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-[11px] text-slate-600 hover:bg-slate-50"
        >
          Cancel
        </button>
      </div>
    </div>
  );
}
