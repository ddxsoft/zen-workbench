import { useState } from 'react';
import { Layers } from 'lucide-react';
import { WorkbenchApiError } from '@zen-agent/workbench-sdk';
import { useWorkbenchStore } from '../../store/workbenchStore.js';

export function StagePillBar() {
  const client = useWorkbenchStore((s) => s.client);
  const activeSessionId = useWorkbenchStore((s) => s.activeSessionId);
  const skillCatalog = useWorkbenchStore((s) => s.skillCatalog);
  const sessionSkills = useWorkbenchStore((s) => s.sessionSkills);
  const refreshActiveSession = useWorkbenchStore((s) => s.refreshActiveSession);
  const reportError = useWorkbenchStore((s) => s.reportError);
  const [busyStage, setBusyStage] = useState<string | null>(null);

  if (!activeSessionId || !sessionSkills) return null;

  const stageSet = new Set<string>();
  for (const entry of skillCatalog) {
    for (const st of entry.stages ?? []) {
      stageSet.add(st);
    }
  }
  if (sessionSkills.active_stage) {
    stageSet.add(sessionSkills.active_stage);
  }
  const stages = Array.from(stageSet);
  if (stages.length === 0) return null;

  const selectStage = async (stage: string | null) => {
    if (!client) return;
    setBusyStage(stage ?? '__clear__');
    try {
      await client.setSessionSkillStage(activeSessionId, {
        stage,
        expected_revision: sessionSkills.revision,
      });
      await refreshActiveSession();
    } catch (err) {
      if (err instanceof WorkbenchApiError && err.status === 409) {
        await refreshActiveSession();
      } else {
        reportError(err, 'Failed to switch stage');
      }
    } finally {
      setBusyStage(null);
    }
  };

  return (
    <div
      data-testid="stage-pill-bar"
      className="flex flex-wrap items-center gap-1.5 border-b border-slate-200 bg-white px-3 py-1.5 text-xs dark:border-slate-800 dark:bg-slate-900"
    >
      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500 dark:text-slate-400">
        <Layers className="h-3.5 w-3.5" />
        <span>Stage:</span>
      </span>
      {stages.map((stage) => {
        const isActive = sessionSkills.active_stage === stage;
        return (
          <button
            key={stage}
            type="button"
            disabled={busyStage !== null}
            onClick={() => void selectStage(isActive ? null : stage)}
            className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium transition ${
              isActive
                ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                : 'bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700'
            }`}
          >
            {stage}
          </button>
        );
      })}
    </div>
  );
}
