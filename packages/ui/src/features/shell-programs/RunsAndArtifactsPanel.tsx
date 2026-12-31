import { useState } from 'react';
import { FileOutput, Terminal, XCircle } from 'lucide-react';
import type { OutputArtifactResponse } from '@zen-agent/workbench-sdk';
import { UntrustedBlock } from '../../security/UntrustedBlock.js';
import { useWorkbenchStore } from '../../store/workbenchStore.js';

export function RunsAndArtifactsPanel() {
  const client = useWorkbenchStore((s) => s.client);
  const sessionId = useWorkbenchStore((s) => s.activeSessionId);
  const embedded = useWorkbenchStore((s) => Boolean(s.host));
  const shellRuns = useWorkbenchStore((s) => s.shellRuns);
  const programRuns = useWorkbenchStore((s) => s.programRuns);
  const stopByRun = useWorkbenchStore((s) => s.streamState.stopDirectiveByRunId);
  const wakeupByHandle = useWorkbenchStore((s) => s.streamState.wakeupByHandle);
  const refreshActiveSession = useWorkbenchStore((s) => s.refreshActiveSession);
  const reportError = useWorkbenchStore((s) => s.reportError);

  const [artifact, setArtifact] = useState<OutputArtifactResponse | null>(null);
  const [artifactStream, setArtifactStream] = useState<'stdout' | 'stderr'>('stdout');
  const [busyId, setBusyId] = useState<string | null>(null);

  if (!sessionId) {
    return <p className="p-3 text-xs text-slate-400">Select a session to inspect runs and artifacts.</p>;
  }

  const openArtifact = async (
    artifactId: string,
    stream: 'stdout' | 'stderr' = artifactStream,
    offsetBytes = 0
  ) => {
    if (!client) return;
    try {
      const res = await client.readOutputArtifact(sessionId, artifactId, {
        stream,
        offset_bytes: offsetBytes,
        limit_bytes: 16_384,
      });
      setArtifact(res);
      setArtifactStream(stream);
    } catch (err) {
      reportError(err, 'Failed to read output artifact');
    }
  };

  const cancelShell = async (handleId: string) => {
    if (!client) return;
    setBusyId(handleId);
    try {
      await client.cancelShellRun(sessionId, handleId);
      await refreshActiveSession();
    } catch (err) {
      reportError(err, 'Failed to cancel shell run');
    } finally {
      setBusyId(null);
    }
  };

  const activeShells = shellRuns?.active ?? [];
  const completedShells = shellRuns?.recent_completed ?? [];

  return (
    <div data-testid="runs-artifacts-panel" className="space-y-3 p-3 text-xs">
      {!embedded && <section className="space-y-1.5">
        <h3 className="flex items-center gap-1.5 font-semibold text-slate-700 dark:text-slate-200">
          <Terminal className="h-3.5 w-3.5" />
          <span>Async Shell Runs ({activeShells.length} active)</span>
        </h3>
        {activeShells.length === 0 && completedShells.length === 0 && (
          <p className="text-[11px] text-slate-400">No shell runs in this session.</p>
        )}
        {[...activeShells, ...completedShells].map((sh) => {
          const wakeup = wakeupByHandle[sh.handle_id];
          return (
            <div key={sh.handle_id} className="rounded border border-slate-200 p-2 space-y-1 dark:border-slate-700">
              <div className="flex items-center justify-between gap-2">
                <span className="truncate font-mono text-[11px] font-medium text-slate-800 dark:text-slate-100">
                  {sh.command_preview}
                </span>
                <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] dark:bg-slate-800 dark:text-slate-300">
                  {sh.status}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-[10px] text-slate-500 dark:text-slate-400">
                <span>{sh.elapsed_ms}ms</span>
                {sh.exit_code !== null && sh.exit_code !== undefined && (
                  <span>exit={sh.exit_code}</span>
                )}
                {wakeup && (
                  <span className="rounded bg-sky-100 px-1 text-sky-800 dark:bg-sky-950/60 dark:text-sky-300">wakeup:{wakeup}</span>
                )}
              </div>
              <div className="flex flex-wrap gap-1.5 pt-0.5">
                {!sh.completed && (
                  <button
                    type="button"
                    disabled={busyId === sh.handle_id}
                    onClick={() => void cancelShell(sh.handle_id)}
                    className="inline-flex items-center gap-1 rounded border border-rose-300 bg-rose-50 px-2 py-0.5 text-[10px] font-medium text-rose-700 hover:bg-rose-100 dark:border-rose-800 dark:bg-rose-950/60 dark:text-rose-200"
                  >
                    <XCircle className="h-3 w-3" />
                    <span>Cancel Shell</span>
                  </button>
                )}
                {sh.artifact_id && (
                  <button
                    type="button"
                    onClick={() => void openArtifact(sh.artifact_id!, 'stdout', 0)}
                    className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2 py-0.5 text-[10px] text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                  >
                    <FileOutput className="h-3 w-3" />
                    <span>View Artifact</span>
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </section>}

      <section className="space-y-1.5">
        <h3 className="font-semibold text-slate-700 dark:text-slate-200">
          Managed Program Runs ({programRuns.length})
        </h3>
        {programRuns.length === 0 && (
          <p className="text-[11px] text-slate-400">No managed program runs recorded.</p>
        )}
        {programRuns.map((run) => {
          const directive = stopByRun[run.run_id];
          const wakeup = wakeupByHandle[run.run_id];
          return (
            <div key={run.run_id} className="rounded border border-slate-200 p-2 space-y-1 dark:border-slate-700">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-[11px] font-medium text-slate-800 dark:text-slate-100">
                  {run.program_id} {run.subcommand}
                </span>
                <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] dark:bg-slate-800 dark:text-slate-300">
                  {run.state}
                </span>
              </div>
              <div className="flex flex-wrap gap-2 text-[10px] text-slate-500 dark:text-slate-400">
                {run.outcome && <span>outcome={run.outcome}</span>}
                {run.exit_code !== null && run.exit_code !== undefined && (
                  <span>exit={run.exit_code}</span>
                )}
                {run.elapsed_ms !== null && run.elapsed_ms !== undefined && (
                  <span>{run.elapsed_ms}ms</span>
                )}
                {run.recovery_of && (
                  <span className="font-mono text-amber-800 dark:text-amber-300">recovery_of:{run.recovery_of}</span>
                )}
                {wakeup && (
                  <span className="rounded bg-sky-100 px-1 text-sky-800 dark:bg-sky-950/60 dark:text-sky-300">wakeup:{wakeup}</span>
                )}
              </div>
              {directive && (
                <div className="rounded bg-rose-50 px-2 py-1 text-[10px] text-rose-900 dark:bg-rose-950/60 dark:text-rose-200">
                  stop_directive: <span className="font-mono font-semibold">{directive.category}</span> —{' '}
                  {directive.reason}
                </div>
              )}
            </div>
          );
        })}
      </section>

      {artifact && (
        <UntrustedBlock
          title={`Artifact ${artifact.artifact_id} (${artifact.stream})`}
          trustLabel={artifact.content_trust}
        >
          <div className="mb-1.5 flex items-center gap-1.5">
            {(['stdout', 'stderr'] as const).map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => void openArtifact(artifact.artifact_id, st, 0)}
                className={`rounded px-2 py-0.5 text-[10px] font-medium ${
                  artifactStream === st
                    ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                    : 'border border-slate-300 bg-white text-slate-700 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200'
                }`}
              >
                {st}
              </button>
            ))}
          </div>
          <pre className="max-h-52 overflow-auto whitespace-pre-wrap font-mono text-[11px] text-slate-900 dark:text-slate-100">
            {artifact.content}
          </pre>
          {!artifact.eof && (
            <button
              type="button"
              onClick={() =>
                void openArtifact(artifact.artifact_id, artifactStream, artifact.next_offset_bytes)
              }
              className="mt-1.5 rounded border border-slate-300 bg-white px-2 py-0.5 text-[10px] hover:bg-slate-50 dark:border-slate-600 dark:bg-slate-800 dark:hover:bg-slate-700"
            >
              Next page ({artifact.next_offset_bytes} / {artifact.total_bytes} bytes)
            </button>
          )}
        </UntrustedBlock>
      )}
    </div>
  );
}
