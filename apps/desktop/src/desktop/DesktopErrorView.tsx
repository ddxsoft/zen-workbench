import { ArrowUpRight, ChevronRight, Folder, FolderOpen, RefreshCw, ShieldAlert, Unplug } from 'lucide-react';
import mark from '../../src-tauri/icons/128x128.png';
import {
  isFailClosedCode,
  normalizeDesktopError,
  type DesktopErrorPayload,
  type RecentWorkspaceDto,
} from './bridge.js';

interface DesktopErrorViewProps {
  error: DesktopErrorPayload;
  workspace?: Pick<RecentWorkspaceDto, 'instance_id' | 'label' | 'path'>;
  recentWorkspaces: RecentWorkspaceDto[];
  onOpenFolder: () => void;
  onSelectWorkspace: (instanceId: string) => void;
  onRetry?: () => void;
  retryLabel?: string;
}

const guidance: Record<string, [string, string]> = {
  'desktop.team_enforced': [
    'This profile cannot run in personal mode',
    'Open a personal workspace with auth.mode = local_dev_single_user and no Feishu integration. Your existing profile has been left unchanged.',
  ],
  'desktop.invalid_service_config': [
    'The workspace configuration is invalid',
    'Check .zen-agent/service.json for invalid JSON or conflicting settings, then reopen the folder.',
  ],
  'desktop.local_workbench_disabled': [
    'Local Workbench is disabled',
    'This profile sets local_workbench.enabled to false in .zen-agent/service.json. Choose a workspace where local access is enabled.',
  ],
  'desktop.non_loopback_config': [
    'A local address is required',
    'Check bind_address and local_workbench.listen_address in service.json. Both must use a loopback address such as 127.0.0.1 or ::1.',
  ],
  'desktop.discovery_invalid': [
    'The engine connection could not be verified',
    'Check .zen-agent/runtime/workbench.json and its parent folders for links or invalid data. Reopen the workspace after the engine has written a valid file.',
  ],
  'desktop.discovery_oversized': [
    'The engine connection file is too large',
    'The 16 KiB limit for workbench.json was exceeded. Check the local engine installation before reopening the folder.',
  ],
  'desktop.sidecar_missing': [
    'The workspace engine is missing',
    'Reinstall Zen Workbench to restore the bundled zen-personal engine.',
  ],
  'desktop.sidecar_exited': [
    'The workspace engine stopped',
    'Restart the engine to resume this workspace, or open another folder.',
  ],
  'desktop.sidecar_start_timeout': [
    'The engine took too long to start',
    'Check the diagnostics and try starting the workspace again.',
  ],
  'desktop.unauthenticated': [
    'The connection expired',
    'Reconnect to the workspace to start a new local session.',
  ],
  'desktop.busy': [
    'The workspace engine is busy',
    'Wait for a running task to finish before trying again.',
  ],
  'desktop.unavailable': [
    'The workspace is offline',
    'Check that the workspace engine is available and try again.',
  ],
};

export function DesktopErrorView({
  error, workspace, recentWorkspaces, onOpenFolder, onSelectWorkspace, onRetry, retryLabel = 'Retry',
}: DesktopErrorViewProps) {
  const { code, message, details, retryable } = normalizeDesktopError(error);
  const blocked = isFailClosedCode(code);
  const [title, hint] = guidance[code] ?? [
    'Could not open the workspace',
    'Check the folder and its configuration, or choose another workspace.',
  ];
  const alternatives = recentWorkspaces.filter((r) => r.instance_id !== workspace?.instance_id);
  const canRetry = !blocked && retryable && onRetry;

  return (
    <main
      data-testid="desktop-error-view"
      className="grid min-h-screen place-items-center bg-slate-50 p-5 text-slate-900 dark:bg-slate-950 dark:text-slate-100"
    >
      <section
        aria-labelledby="desktop-error-title"
        className="w-full min-w-0 max-w-xl overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900"
      >
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-6 py-4 dark:border-slate-800">
          <div className="flex items-center gap-2 text-sm font-semibold">
            <img alt="" src={mark} className="size-6" />
            Zen Workbench
          </div>
          <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ${
            blocked ? 'bg-amber-50 text-amber-900 dark:bg-amber-950/60 dark:text-amber-200' : 'bg-teal-50 text-teal-900 dark:bg-teal-950/60 dark:text-teal-200'
          }`}>
            {blocked ? <ShieldAlert className="size-3.5" /> : <Unplug className="size-3.5" />}
            {blocked ? 'Fail-Closed Policy' : 'Engine Recovery'}
          </span>
        </div>

        <div className="p-6">
          {workspace && (
            <div className="mb-3 flex items-center gap-2 text-xs text-slate-600 dark:text-slate-400" title={workspace.path}>
              <Folder className="size-4 shrink-0" aria-hidden="true" />
              <span className="max-w-1/2 truncate font-medium text-slate-800 dark:text-slate-200">{workspace.label}</span>
              <span className="truncate font-mono">{workspace.path}</span>
            </div>
          )}
          <div role="alert">
            <h1 id="desktop-error-title" className="text-xl font-semibold tracking-tight">{title}</h1>
            <p className="mt-2 text-sm leading-6 text-slate-600 [overflow-wrap:anywhere] dark:text-slate-400">{hint}</p>
          </div>
          <div className="my-5 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-700 dark:border-slate-700 dark:bg-slate-950/70 dark:text-slate-300">
            <code className="inline-block max-w-full break-all rounded bg-slate-200/70 px-1.5 py-0.5 font-mono text-[11px] dark:bg-slate-800 dark:text-slate-200">{code}</code>
            <p className="mt-2 leading-5 [overflow-wrap:anywhere]">{message}</p>
            {details?.trim() && (
              <details className="group mt-2 border-t border-slate-200 pt-2 dark:border-slate-700">
                <summary className="flex w-fit cursor-pointer list-none items-center gap-1 font-medium text-slate-800 dark:text-slate-200">
                  <ChevronRight className="size-3.5 group-open:rotate-90" aria-hidden="true" />
                  Diagnostics
                </summary>
                <pre className="mt-2 max-h-36 overflow-auto whitespace-pre-wrap break-all font-mono text-[11px]">{details}</pre>
              </details>
            )}
          </div>
          <div className="flex flex-wrap gap-2 text-sm font-medium">
            {canRetry && (
              <button type="button" onClick={onRetry} className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-3.5 py-2 text-white hover:bg-slate-700 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-white">
                <RefreshCw aria-hidden="true" className="size-4" />
                {retryLabel}
              </button>
            )}
            <button
              type="button"
              onClick={onOpenFolder}
              className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 ${
                canRetry ? 'border border-slate-300 hover:bg-slate-50 dark:border-slate-600 dark:hover:bg-slate-800' : 'bg-slate-900 text-white hover:bg-slate-700 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-white'
              }`}
            >
              <FolderOpen aria-hidden="true" className="size-4" />
              Open Another Folder…
            </button>
          </div>
        </div>
        {alternatives.length > 0 && (
          <nav aria-label="Recent workspaces" className="border-t border-slate-200 px-4 py-4 dark:border-slate-800">
            <h2 className="mb-1 px-2 text-xs font-medium text-slate-600 dark:text-slate-400">Recent workspaces</h2>
            <div className="max-h-44 overflow-auto">
              {alternatives.map((item) => (
                <button
                  key={item.instance_id}
                  type="button"
                  onClick={() => onSelectWorkspace(item.instance_id)}
                  title={item.path}
                  className="flex w-full items-center gap-2 rounded-md px-2 py-2 text-left hover:bg-slate-50 dark:hover:bg-slate-800"
                >
                  <Folder className="size-4 shrink-0 text-slate-500 dark:text-slate-400" aria-hidden="true" />
                  <span className="max-w-1/2 truncate text-sm font-medium">{item.label}</span>
                  <span className="flex-1 truncate font-mono text-xs text-slate-500 dark:text-slate-400">{item.path}</span>
                  <ArrowUpRight className="size-4 shrink-0 text-slate-500 dark:text-slate-400" aria-hidden="true" />
                </button>
              ))}
            </div>
          </nav>
        )}
      </section>
    </main>
  );
}
