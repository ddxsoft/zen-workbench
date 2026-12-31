import { useState } from 'react';
import { ChevronDown, ChevronUp, ExternalLink, Terminal, XCircle } from 'lucide-react';
import { useWorkbenchStore } from '../../store/workbenchStore.js';

/**
 * Persistent expandable bar above the composer merging async shell handles
 * (`/shell-runs`) and managed program runs (`/programs/runs`) with SSE
 * `wakeup_disposition` projection. One-click cancel is exposed ONLY for shell
 * handles (`POST /sessions/:id/shell-runs/:handle_id/cancel`).
 */
export interface LiveMultiHandleStripProps {
  onOpenInspector?: () => void;
}

export function LiveMultiHandleStrip({ onOpenInspector }: LiveMultiHandleStripProps = {}) {
  const client = useWorkbenchStore((s) => s.client);
  const activeSessionId = useWorkbenchStore((s) => s.activeSessionId);
  const shellRuns = useWorkbenchStore((s) => s.shellRuns);
  const programRuns = useWorkbenchStore((s) => s.programRuns);
  const wakeupByHandle = useWorkbenchStore((s) => s.streamState.wakeupByHandle);
  const refreshActiveSession = useWorkbenchStore((s) => s.refreshActiveSession);
  const reportError = useWorkbenchStore((s) => s.reportError);

  const [expanded, setExpanded] = useState(false);
  const [cancellingId, setCancellingId] = useState<string | null>(null);

  const activeShells = shellRuns?.active ?? [];
  const recentShells = shellRuns?.recent_completed ?? [];
  const totalCount = activeShells.length + recentShells.length + programRuns.length;

  if (totalCount === 0) return null;

  const cancelShell = async (handleId: string) => {
    if (!client || !activeSessionId) return;
    setCancellingId(handleId);
    try {
      await client.cancelShellRun(activeSessionId, handleId);
      await refreshActiveSession();
    } catch (err) {
      reportError(err, 'Failed to cancel shell run');
    } finally {
      setCancellingId(null);
    }
  };

  return (
    <div
      data-testid="live-multi-handle-strip"
      className="border-t border-slate-200 bg-slate-100/80 text-xs dark:border-slate-800 dark:bg-slate-900/90"
    >
      <div className="flex items-center justify-between px-3 py-1.5">
        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          className="inline-flex items-center gap-1.5 font-medium text-slate-700 dark:text-slate-200"
        >
          <Terminal className="h-3.5 w-3.5 text-slate-500 dark:text-slate-400" />
          <span>
            Live Handles: {activeShells.length} active shell, {programRuns.length} program runs
          </span>
          {expanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronUp className="h-3.5 w-3.5" />}
        </button>
        {onOpenInspector && (
          <button
            type="button"
            onClick={onOpenInspector}
            className="inline-flex items-center gap-1 text-[11px] text-sky-700 hover:underline dark:text-sky-400"
          >
            <span>Inspector</span>
            <ExternalLink className="h-3 w-3" />
          </button>
        )}
      </div>

      {expanded && (
        <div className="max-h-40 space-y-1.5 overflow-y-auto border-t border-slate-200 bg-white px-3 py-2 dark:border-slate-800 dark:bg-slate-950">
          {activeShells.map((sh) => {
            const wakeup = wakeupByHandle[sh.handle_id];
            return (
              <div
                key={sh.handle_id}
                className="flex items-center justify-between gap-2 rounded border border-slate-200 px-2 py-1 dark:border-slate-700"
              >
                <div className="min-w-0 flex-1">
                  <span className="font-mono text-[11px] font-medium text-slate-800 dark:text-slate-100">
                    [shell] {sh.command_preview}
                  </span>
                  <span className="ml-2 text-[10px] text-slate-500 dark:text-slate-400">
                    {sh.status} · {sh.elapsed_ms}ms
                  </span>
                  {wakeup && (
                    <span className="ml-2 rounded bg-sky-100 px-1 py-0.5 font-mono text-[10px] text-sky-800 dark:bg-sky-950/60 dark:text-sky-300">
                      wakeup:{wakeup}
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  disabled={cancellingId === sh.handle_id}
                  onClick={() => void cancelShell(sh.handle_id)}
                  className="inline-flex items-center gap-1 rounded border border-rose-300 bg-rose-50 px-2 py-0.5 text-[10px] font-medium text-rose-700 hover:bg-rose-100 disabled:opacity-50 dark:border-rose-800 dark:bg-rose-950/60 dark:text-rose-200"
                >
                  <XCircle className="h-3 w-3" />
                  <span>Cancel Shell</span>
                </button>
              </div>
            );
          })}

          {programRuns.slice(0, 5).map((run) => {
            const wakeup = wakeupByHandle[run.run_id];
            return (
              <div
                key={run.run_id}
                className="flex items-center justify-between gap-2 rounded border border-slate-200 px-2 py-1 dark:border-slate-700"
              >
                <div className="min-w-0 flex-1 truncate">
                  <span className="font-mono text-[11px] font-medium text-slate-800 dark:text-slate-100">
                    [program] {run.program_id} {run.subcommand}
                  </span>
                  <span className="ml-2 text-[10px] text-slate-500 dark:text-slate-400">
                    {run.state}
                    {run.outcome ? ` (${run.outcome})` : ''}
                  </span>
                  {wakeup && (
                    <span className="ml-2 rounded bg-sky-100 px-1 py-0.5 font-mono text-[10px] text-sky-800 dark:bg-sky-950/60 dark:text-sky-300">
                      wakeup:{wakeup}
                    </span>
                  )}
                </div>
                <span className="text-[10px] text-slate-400 dark:text-slate-500">Use turn cancel/interrupt</span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
