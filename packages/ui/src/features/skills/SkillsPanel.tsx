import { useState } from 'react';
import { Check, Layers, Plus, Trash2 } from 'lucide-react';
import { WorkbenchApiError } from '@zen-agent/workbench-sdk';
import { useWorkbenchStore } from '../../store/workbenchStore.js';

export function SkillsPanel() {
  const client = useWorkbenchStore((s) => s.client);
  const sessionId = useWorkbenchStore((s) => s.activeSessionId);
  const catalog = useWorkbenchStore((s) => s.skillCatalog);
  const sessionSkills = useWorkbenchStore((s) => s.sessionSkills);
  const refreshActiveSession = useWorkbenchStore((s) => s.refreshActiveSession);
  const reportError = useWorkbenchStore((s) => s.reportError);

  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  if (!sessionId) {
    return <p className="p-3 text-xs text-slate-400">Select a session to manage skills.</p>;
  }

  const attachedNames = new Set((sessionSkills?.active ?? []).map((s) => s.skill_name));
  const pendingProposals = sessionSkills?.pending ?? [];

  const handlePrepare = async (skillName: string) => {
    if (!client) return;
    setBusy(skillName);
    setNotice(null);
    try {
      await client.prepareSessionSkill(sessionId, { skill_name: skillName });
      await refreshActiveSession();
    } catch (err) {
      reportError(err, 'Failed to prepare skill');
    } finally {
      setBusy(null);
    }
  };

  const handleConfirm = async (skillName: string, proposalId: string) => {
    if (!client || !sessionSkills) return;
    setBusy(proposalId);
    setNotice(null);
    try {
      await client.confirmSessionSkill(sessionId, {
        skill_name: skillName,
        proposal_id: proposalId,
        expected_revision: sessionSkills.revision,
      });
      await refreshActiveSession();
    } catch (err) {
      if (err instanceof WorkbenchApiError && err.status === 409) {
        setNotice('Skill revision changed (409). Refreshed latest state.');
        await refreshActiveSession();
      } else {
        reportError(err, 'Failed to confirm skill');
      }
    } finally {
      setBusy(null);
    }
  };

  const handleDetach = async (skillName: string) => {
    if (!client || !sessionSkills) return;
    setBusy(skillName);
    setNotice(null);
    try {
      await client.detachSessionSkill(sessionId, skillName, sessionSkills.revision);
      await refreshActiveSession();
    } catch (err) {
      if (err instanceof WorkbenchApiError && err.status === 409) {
        setNotice('Skill revision changed (409). Refreshed latest state.');
        await refreshActiveSession();
      } else {
        reportError(err, 'Failed to detach skill');
      }
    } finally {
      setBusy(null);
    }
  };

  return (
    <div data-testid="skills-panel" className="space-y-3 p-3 text-xs">
      {notice && (
        <div className="rounded border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-900 dark:border-amber-800 dark:bg-amber-950/60 dark:text-amber-200">
          {notice}
        </div>
      )}

      {pendingProposals.length > 0 && (
        <section className="space-y-1.5">
          <h3 className="font-semibold text-amber-900 dark:text-amber-300">Pending Review (Step 2: Confirm)</h3>
          {pendingProposals.map((p) => (
            <div
              key={p.proposal_id}
              className="flex items-center justify-between gap-2 rounded border border-amber-300 bg-amber-50/70 p-2 dark:border-amber-800 dark:bg-amber-950/40"
            >
              <div className="min-w-0">
                <p className="truncate font-mono text-[11px] font-medium">{p.skill_name}</p>
                <p className="font-mono text-[10px] text-slate-500 dark:text-slate-400">
                  digest: {p.content_identity_digest.slice(0, 12)}
                </p>
              </div>
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => void handleConfirm(p.skill_name, p.proposal_id)}
                className="inline-flex items-center gap-1 rounded bg-emerald-600 px-2 py-1 text-[10px] font-medium text-white hover:bg-emerald-700"
              >
                <Check className="h-3 w-3" />
                <span>Confirm</span>
              </button>
            </div>
          ))}
        </section>
      )}

      <section className="space-y-1.5">
        <h3 className="flex items-center gap-1.5 font-semibold text-slate-700 dark:text-slate-200">
          <Layers className="h-3.5 w-3.5" />
          <span>Attached Skills ({sessionSkills?.active.length ?? 0})</span>
        </h3>
        {(sessionSkills?.active ?? []).length === 0 && (
          <p className="text-[11px] text-slate-400">No skills attached to this session.</p>
        )}
        {(sessionSkills?.active ?? []).map((att) => (
          <div
            key={att.skill_name}
            className="flex items-center justify-between gap-2 rounded border border-slate-200 p-2 dark:border-slate-700"
          >
            <span className="truncate font-mono text-[11px] font-medium">{att.skill_name}</span>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void handleDetach(att.skill_name)}
              className="inline-flex items-center gap-1 rounded border border-rose-300 px-2 py-0.5 text-[10px] text-rose-700 hover:bg-rose-50 dark:border-rose-800 dark:text-rose-300 dark:hover:bg-rose-950/60"
            >
              <Trash2 className="h-3 w-3" />
              <span>Detach</span>
            </button>
          </div>
        ))}
      </section>

      <section className="space-y-1.5">
        <h3 className="font-semibold text-slate-700 dark:text-slate-200">Workspace Catalog ({catalog.length})</h3>
        {catalog.map((entry) => {
          const isAttached = attachedNames.has(entry.skill_name);
          return (
            <div
              key={entry.skill_name}
              className="rounded border border-slate-200 p-2 space-y-1 dark:border-slate-700"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="truncate font-mono text-[11px] font-medium text-slate-900 dark:text-slate-100">
                  {entry.display_name || entry.skill_name}
                </span>
                {entry.package_version && (
                  <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                    v{entry.package_version}
                  </span>
                )}
              </div>
              {entry.description && <p className="text-[11px] text-slate-600 dark:text-slate-400">{entry.description}</p>}
              {entry.stages.length > 0 && (
                <div className="flex flex-wrap gap-1">
                  {entry.stages.map((st) => (
                    <span
                      key={st}
                      className="rounded-full bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                    >
                      {st}
                    </span>
                  ))}
                </div>
              )}
              {!isAttached && entry.is_attachable && (
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() => void handlePrepare(entry.skill_name)}
                  className="inline-flex items-center gap-1 rounded bg-slate-900 px-2 py-0.5 text-[10px] font-medium text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-white"
                >
                  <Plus className="h-3 w-3" />
                  <span>Prepare Attach</span>
                </button>
              )}
            </div>
          );
        })}
      </section>
    </div>
  );
}
