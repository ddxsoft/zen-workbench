import { useEffect, useState, type FormEvent } from 'react';
import { OctagonX, Send, Square } from 'lucide-react';
import { useWorkbenchStore } from '../../store/workbenchStore.js';

export function TurnComposer() {
  const client = useWorkbenchStore((s) => s.client);
  const activeSessionId = useWorkbenchStore((s) => s.activeSessionId);
  const skillCatalog = useWorkbenchStore((s) => s.skillCatalog);
  const createSession = useWorkbenchStore((s) => s.createSession);
  const refreshActiveSession = useWorkbenchStore((s) => s.refreshActiveSession);
  const reportError = useWorkbenchStore((s) => s.reportError);

  const [prompt, setPrompt] = useState('');
  const [subagentPreset, setSubagentPreset] = useState<'' | 'readonly' | 'web_research'>('');
  const [selectedSkill, setSelectedSkill] = useState('');
  const [activeTurnId, setActiveTurnId] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    setActiveTurnId(null);
  }, [activeSessionId]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const text = prompt.trim();
    if (!client || !text) return;
    setSubmitting(true);
    try {
      let sid = activeSessionId;
      if (!sid) {
        const created = await createSession(text.slice(0, 48));
        sid = created?.session_id ?? null;
      }
      if (!sid) return;
      const res = await client.submitTurn(sid, {
        prompt: text,
        skill_names: selectedSkill ? [selectedSkill] : undefined,
        interaction_capabilities: ['question', 'plan_review'],
        subagent_preset: subagentPreset || undefined,
      });
      setActiveTurnId(res.turn_id);
      setPrompt('');
      await refreshActiveSession();
    } catch (err) {
      reportError(err, 'Failed to submit turn');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancelTurn = async () => {
    if (!client || !activeSessionId || !activeTurnId) return;
    try {
      await client.cancelTurn(activeSessionId, activeTurnId, { reason: 'user cancelled from workbench' });
      setActiveTurnId(null);
      await refreshActiveSession();
    } catch (err) {
      reportError(err, 'Failed to cancel turn');
    }
  };

  const handleInterrupt = async () => {
    if (!client || !activeSessionId) return;
    try {
      await client.interruptSession(activeSessionId);
      setActiveTurnId(null);
      await refreshActiveSession();
    } catch (err) {
      reportError(err, 'Failed to interrupt session');
    }
  };

  return (
    <form
      onSubmit={handleSubmit}
      className="border-t border-slate-200 bg-white px-3 py-2.5"
    >
      <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px]">
        <div className="flex flex-wrap items-center gap-1.5">
          <select
            aria-label="Subagent Preset"
            value={subagentPreset}
            onChange={(e) =>
              setSubagentPreset(e.target.value as '' | 'readonly' | 'web_research')
            }
            className="rounded border border-slate-200 bg-white px-2 py-0.5 text-[11px] focus:border-slate-500 focus:outline-none"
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
              className="max-w-40 rounded border border-slate-200 bg-white px-2 py-0.5 text-[11px] focus:border-slate-500 focus:outline-none"
            >
              <option value="">Skill: auto</option>
              {skillCatalog.map((s) => (
                <option key={s.skill_name} value={s.skill_name}>
                  {s.display_name || s.skill_name}
                </option>
              ))}
            </select>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          {activeTurnId && (
            <button
              type="button"
              onClick={() => void handleCancelTurn()}
              className="inline-flex items-center gap-1 rounded border border-amber-300 bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-900 hover:bg-amber-100"
            >
              <Square className="h-3 w-3" />
              <span>Cancel Turn</span>
            </button>
          )}
          {activeSessionId && (
            <button
              type="button"
              onClick={() => void handleInterrupt()}
              className="inline-flex items-center gap-1 rounded border border-rose-300 bg-rose-50 px-2 py-0.5 text-[11px] font-medium text-rose-800 hover:bg-rose-100"
            >
              <OctagonX className="h-3 w-3" />
              <span>Interrupt</span>
            </button>
          )}
        </div>
      </div>

      <div className="flex gap-2">
        <textarea
          rows={2}
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder="Send a message to zen-personal..."
          className="flex-1 resize-none rounded-md border border-slate-300 px-3 py-2 text-xs focus:border-slate-900 focus:outline-none"
        />
        <button
          type="submit"
          disabled={submitting || !prompt.trim()}
          className="inline-flex items-center gap-1.5 self-end rounded-md bg-slate-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
        >
          <Send className="h-3.5 w-3.5" />
          <span>Send</span>
        </button>
      </div>
    </form>
  );
}
