import { AlertOctagon, ArrowUpRight } from 'lucide-react';
import type { StopDirective } from '@zen-agent/workbench-sdk';

export interface StopDirectiveBannerProps {
  directive: StopDirective;
  onInspectRun?: (runId: string) => void;
}

/**
 * Non-dismissible guard banner hydrated from SSE `ToolCallCompleted.stop_directive`
 * across all 6 canonical categories (`outcome_unknown`, `approval_required`,
 * `version_conflict`, `write_ambiguous`, `unresolved_operation`, `blocker_stop`).
 */
export function StopDirectiveBanner({ directive, onInspectRun }: StopDirectiveBannerProps) {
  return (
    <div
      role="alert"
      data-testid="stop-directive-banner"
      data-stop-category={directive.category}
      className="rounded-lg border border-rose-300 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-950 shadow-xs dark:border-rose-800 dark:bg-rose-950/50 dark:text-rose-100"
    >
      <div className="flex items-start gap-2.5">
        <AlertOctagon className="mt-0.5 h-4 w-4 shrink-0 text-rose-600 dark:text-rose-400" />
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold">Execution Guardrail Triggered</span>
            <span className="rounded bg-rose-200/80 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-rose-900 dark:bg-rose-900/70 dark:text-rose-200">
              {directive.category}
            </span>
          </div>
          {directive.reason && <p className="text-rose-900 dark:text-rose-200">{directive.reason}</p>}
          {directive.allowed_next_action && (
            <p className="text-[11px] text-rose-800 dark:text-rose-300">
              <span className="font-medium">Allowed next action:</span> {directive.allowed_next_action}
            </p>
          )}
          {directive.recovery_of && (
            <div className="pt-0.5">
              {onInspectRun ? (
                <button
                  type="button"
                  onClick={() => onInspectRun(directive.recovery_of!)}
                  className="inline-flex items-center gap-1 font-mono text-[11px] text-rose-800 underline hover:text-rose-950 dark:text-rose-300 dark:hover:text-rose-100"
                >
                  <span>recovery_of: {directive.recovery_of}</span>
                  <ArrowUpRight className="h-3 w-3" />
                </button>
              ) : (
                <span className="font-mono text-[11px] text-rose-800 dark:text-rose-300">
                  recovery_of: {directive.recovery_of}
                </span>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
