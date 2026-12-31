import { useEffect, useState, type FormEvent, type KeyboardEvent } from 'react';
import { OctagonX, Send, Square } from 'lucide-react';
import type { SubmitTurnRequest, TranscriptItem } from '@zen-agent/workbench-sdk';
import { usePreferencesStore } from '../../store/preferencesStore.js';
import { useWorkbenchStore } from '../../store/workbenchStore.js';

interface AcceptedTurn {
  sessionId: string;
  turnId: string;
  submittedAfter: number;
  previousTaskId?: string | null;
  body: SubmitTurnRequest;
}

function lastUnansweredPrompt(items: TranscriptItem[]) {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]!;
    if (item.role === 'tool' || item.source_event_type === 'AssistantTurnInterrupted') continue;
    return item.role === 'user' ? item : null;
  }
  return null;
}

function hasLaterPrompt(items: TranscriptItem[], saved: TranscriptItem, request: AcceptedTurn) {
  const sequence = saved.sequence_no ?? 0;
  if (sequence <= request.submittedAfter) return false;
  // Two clients can send identical text. Only the first new user item can
  // belong to this request, even if neither submission was streamed.
  return (saved.text ?? saved.content) !== request.body.prompt || items.some((item) =>
    item.role === 'user' && (item.sequence_no ?? 0) > request.submittedAfter && (item.sequence_no ?? 0) < sequence);
}

export function TurnComposer({ embedded = false, canSubmit = true } = {}) {
  const host = useWorkbenchStore((s) => s.host);
  const session = useWorkbenchStore((s) => s.activeSession);
  const transcript = useWorkbenchStore((s) =>
    !embedded && (!s.latestTurn || s.transcriptThrough >= s.latestTurn.sequenceNo) ? s.transcript : null);
  const saved = transcript && lastUnansweredPrompt(transcript);
  const latest = useWorkbenchStore((s) => s.latestTurn);
  const restoring = useWorkbenchStore((s) => Boolean(s.activeSessionId && !s.activeSession));
  const interrupted = !embedded && session?.lifecycle_state === 'INTERRUPTED';
  const readOnly = !canSubmit || restoring || interrupted;
  const waiting = useWorkbenchStore((s) => (
    s.pendingApprovals.length > 0 || !!s.pendingInteraction?.interaction ||
    ['QUEUED', 'PLANNED', 'EXECUTING', 'WAITING_TOOL', 'WAITING_APPROVAL', 'WAITING_INTERACTION']
      .includes(s.activeSession?.latest_task_lifecycle_state ?? '')
  ));
  const client = useWorkbenchStore((s) => s.client);
  const activeSessionId = useWorkbenchStore((s) => s.activeSessionId);
  const skillCatalog = useWorkbenchStore((s) => s.skillCatalog);
  const createSession = useWorkbenchStore((s) => s.createSession);
  const refreshActiveSession = useWorkbenchStore((s) => s.refreshActiveSession);
  const reportError = useWorkbenchStore((s) => s.reportError);
  const submitShortcut = usePreferencesStore((s) => s.preferences.submitShortcut);

  const [prompt, setPrompt] = useState('');
  const [subagentPreset, setSubagentPreset] = useState<'' | 'readonly' | 'web_research'>('');
  const [selectedSkill, setSelectedSkill] = useState('');
  const [accepted, setAccepted] = useState<AcceptedTurn | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    setAccepted((prev) => prev?.sessionId === activeSessionId ? prev : null);
  }, [activeSessionId]);

  // The stream can settle the turn before the POST returns its acceptance.
  const local = accepted?.sessionId === activeSessionId ? accepted : null;
  const streamed = local && latest && latest.sequenceNo <= local.submittedAfter ? null : latest;
  // A refresh can reveal another client's task before its stream reconnects.
  const superseded = streamed
    ? (saved?.sequence_no ?? 0) > streamed.sequenceNo ||
      (streamed.taskId && session?.latest_task_id && streamed.taskId !== session.latest_task_id &&
        (session.runtime_event_count ?? 0) >= streamed.sequenceNo)
    : local && transcript && saved && hasLaterPrompt(transcript, saved, local);
  const currentTurn = superseded ? null : streamed;
  const sent = superseded || (currentTurn?.turnId && currentTurn.turnId !== local?.turnId) ? null : local;
  const snapshotMatches = !sent || (session?.latest_task_id && session.latest_task_id !== sent.previousTaskId);
  const status = currentTurn?.status ?? (snapshotMatches ? session?.latest_task_lifecycle_state : null);
  const settled = !embedded && ['COMPLETED', 'CANCELED', 'CANCELLED', 'FAILED'].includes(status ?? '');
  const activeTurnId = !settled && !interrupted ? sent?.turnId : null;
  const failed = !embedded && status === 'FAILED';
  const retryText = currentTurn?.prompt ?? saved?.text ?? saved?.content;
  // Snapshot text alone cannot prove which turn selected skills or a preset.
  const original = sent && sent.turnId === currentTurn?.turnId ? sent.body : null;
  const retryBody = failed ? original ?? (retryText ? {
    prompt: retryText, interaction_capabilities: ['question', 'plan_review'],
  } : null) : null;

  const submit = async (retry?: SubmitTurnRequest) => {
    const text = retry?.prompt ?? prompt.trim();
    if (!client || !text || !canSubmit || restoring || submitting || waiting || (interrupted && !retry)) return;
    setSubmitting(true);
    let prepared: string | undefined;
    try {
      // Capture the host context before creating a session can yield to the user.
      const body = retry ?? host?.().prepareTurn?.(text) ?? {
        prompt: text,
        interaction_capabilities: ['question', 'plan_review'],
        ...(!embedded && {
          skill_names: selectedSkill ? [selectedSkill] : undefined,
          subagent_preset: subagentPreset || undefined,
        }),
      };
      prepared = 'turn_id' in body ? body.turn_id ?? undefined : undefined;
      let sid = interrupted ? null : activeSessionId;
      if (!sid) {
        const title = Array.from(text.replace(/\p{Cc}/gu, ' ')).slice(0, 48).join('').trim();
        const created = await createSession(embedded ? undefined : title || undefined);
        sid = created?.session_id ?? null;
      }
      const current = useWorkbenchStore.getState();
      if (!sid || client !== current.client || host !== current.host || host?.().canSubmit === false || !current.connected ||
          current.activeSessionId !== sid || current.sessionMissing || current.activeSession?.lifecycle_state === 'INTERRUPTED') return;
      const res = await client.submitTurn(sid, body);
      const after = useWorkbenchStore.getState();
      if (client !== after.client || host !== after.host || sid !== after.activeSessionId ||
          (!host && current.streamAbort !== after.streamAbort)) return;
      prepared = undefined;
      host?.().onTurnAccepted?.(res.turn_id);
      setAccepted({
        sessionId: sid, turnId: res.turn_id, body,
        submittedAfter: Math.max(current.streamState.lastSequenceNo, current.transcriptThrough),
        previousTaskId: current.activeSession?.latest_task_id,
      });
      if (!retry) setPrompt((draft) => draft === prompt ? '' : draft);
      await refreshActiveSession();
    } catch (err) {
      if (host === useWorkbenchStore.getState().host) reportError(err, 'Failed to submit turn');
    } finally {
      if (prepared && host === useWorkbenchStore.getState().host) host?.().onTurnRejected?.(prepared);
      setSubmitting(false);
    }
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    void submit();
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229 || e.key !== 'Enter') return;
    if (submitShortcut === 'enter') {
      if (!e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        void submit();
      }
    } else if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      void submit();
    }
  };

  const handleCancelTurn = async () => {
    if (!client || !activeSessionId || !activeTurnId) return;
    try {
      await client.cancelTurn(activeSessionId, activeTurnId, { reason: 'user cancelled from workbench' });
      setAccepted(null);
      await refreshActiveSession();
    } catch (err) {
      reportError(err, 'Failed to cancel turn');
    }
  };

  const handleInterrupt = async () => {
    if (!client || !activeSessionId) return;
    try {
      await client.interruptSession(activeSessionId);
      if (embedded) setAccepted(null);
      await refreshActiveSession();
    } catch (err) {
      reportError(err, 'Failed to interrupt session');
    }
  };

  return (
    <form
      onSubmit={handleSubmit}
      className="border-t border-slate-200 bg-white px-3 py-2.5 dark:border-slate-800 dark:bg-slate-900"
    >
      {(failed || interrupted) && (
        <div role="alert" className="mb-2 flex items-center justify-between gap-3 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-950 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-200">
          <div>
            {failed && <p>{currentTurn?.message || 'The last turn failed.'}</p>}
            {interrupted && <p>This session was interrupted. Start a new session to continue.</p>}
          </div>
          {retryBody && (
            <button
              type="button"
              disabled={!canSubmit || submitting || waiting}
              onClick={() => void submit(retryBody)}
              className="shrink-0 rounded border border-amber-300 bg-white px-2 py-1 font-medium hover:bg-amber-100 disabled:opacity-50 dark:border-amber-700 dark:bg-slate-900 dark:hover:bg-amber-900/50"
            >
              {interrupted ? 'Retry in new session' : 'Retry'}
            </button>
          )}
        </div>
      )}
      <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px]">
        {!embedded && <div className="flex flex-wrap items-center gap-1.5">
          <select
            aria-label="Subagent Preset"
            value={subagentPreset}
            onChange={(e) =>
              setSubagentPreset(e.target.value as '' | 'readonly' | 'web_research')
            }
            className="rounded border border-slate-200 bg-white px-2 py-0.5 text-[11px] focus:border-slate-500 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
          >
            <option value="">Subagent: none</option>
            <option value="readonly">Subagent: readonly</option>
            <option value="web_research">Subagent: web_research</option>
          </select>
          {skillCatalog.length > 0 && (
            <select
              aria-label="Turn Skill"
              value={selectedSkill}
              onChange={(e) => setSelectedSkill(e.target.value)}
              className="max-w-40 rounded border border-slate-200 bg-white px-2 py-0.5 text-[11px] focus:border-slate-500 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
            >
              <option value="">Skill: auto</option>
              {skillCatalog.map((s) => (
                <option key={s.skill_name} value={s.skill_name}>
                  {s.display_name || s.skill_name}
                </option>
              ))}
            </select>
          )}
        </div>}
        <div className="flex items-center gap-1.5">
          {!readOnly && activeTurnId && (
            <button
              type="button"
              onClick={() => void handleCancelTurn()}
              className="inline-flex items-center gap-1 rounded border border-amber-300 bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-900 hover:bg-amber-100 dark:border-amber-700 dark:bg-amber-950/60 dark:text-amber-200 dark:hover:bg-amber-900/60"
            >
              <Square className="h-3 w-3" />
              <span>Cancel Turn</span>
            </button>
          )}
          {!readOnly && activeSessionId && (
            <button
              type="button"
              onClick={() => void handleInterrupt()}
              className="inline-flex items-center gap-1 rounded border border-rose-300 bg-rose-50 px-2 py-0.5 text-[11px] font-medium text-rose-800 hover:bg-rose-100 dark:border-rose-800 dark:bg-rose-950/60 dark:text-rose-200 dark:hover:bg-rose-900/60"
            >
              <OctagonX className="h-3 w-3" />
              <span>Interrupt</span>
            </button>
          )}
        </div>
      </div>

      <div className="flex gap-2">
        <textarea
          disabled={readOnly}
          rows={2}
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="Send a message to zen-personal..."
          className="min-w-0 flex-1 resize-none rounded-md border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-slate-900 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:placeholder:text-slate-500 dark:focus:border-slate-400"
        />
        <button
          type="submit"
          disabled={readOnly || waiting || submitting || !prompt.trim()}
          className="inline-flex items-center gap-1.5 self-end rounded-md bg-slate-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-white"
        >
          <Send className="h-3.5 w-3.5" />
          <span>Send</span>
        </button>
      </div>
    </form>
  );
}
