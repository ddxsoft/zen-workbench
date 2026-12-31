import { useEffect, useId, useRef, useState } from 'react';
import { ChevronDown, FolderOpen, LoaderCircle, RefreshCw, Server, Trash2 } from 'lucide-react';
import type { WorkbenchHostPlugin } from '@zen-agent/workbench-ui';
import { normalizeDesktopError, type WorkspaceReadyPayload } from './bridge.js';

interface WorkspaceActionsProps {
  workspace: WorkspaceReadyPayload;
  onOpenFolder: () => void;
  onRestartWorkspace: () => void;
  onRemoveRecent: (instanceId: string) => Promise<void>;
}

export function createDesktopWorkspacePlugin(props: WorkspaceActionsProps): WorkbenchHostPlugin {
  return {
    id: 'zen-desktop-workspace',
    label: 'Desktop workspace',
    headerActions: () => <WorkspaceActions {...props} />,
    settingsSections: [
      {
        id: 'desktop-workspace',
        label: 'Desktop & Workspace',
        description: 'Managed workspace engine, pool usage, and recent folders.',
        group: 'system',
        icon: <Server className="size-3.5 shrink-0" aria-hidden="true" />,
        render: ({ close }) => <DesktopWorkspaceSettingsSection {...props} onClose={close} />,
      },
    ],
  };
}

function DesktopWorkspaceSettingsSection({
  workspace,
  onOpenFolder,
  onRestartWorkspace,
  onRemoveRecent,
  onClose,
}: WorkspaceActionsProps & { onClose: () => void }) {
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { managed_count: count, max_managed: max } = workspace.sidecar_summary;
  const external = workspace.mode === 'attached_external';
  const mode = external ? 'External' : 'Managed';
  const inactive = workspace.recent_workspaces.filter((r) => r.instance_id !== workspace.instance_id);

  async function remove(id: string) {
    if (pending) return;
    setPending(id);
    setError(null);
    try {
      await onRemoveRecent(id);
    } catch (err) {
      setError(normalizeDesktopError(err).message);
    } finally {
      setPending(null);
    }
  }

  return (
    <div data-testid="settings-section-desktop-workspace" className="space-y-5 text-xs">
      <section className="space-y-3 rounded-lg border border-slate-200 bg-slate-50 p-3 dark:border-slate-700 dark:bg-slate-900/70">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <h3 className="truncate font-semibold text-slate-900 dark:text-slate-100">
              {workspace.label}
            </h3>
            <p className="truncate font-mono text-[11px] text-slate-500 dark:text-slate-400" title={workspace.path}>
              {workspace.path}
            </p>
          </div>
          <span className="inline-flex items-center gap-1 rounded-full bg-teal-100 px-2 py-0.5 text-[10px] font-medium text-teal-900 dark:bg-teal-950/60 dark:text-teal-300">
            {mode} · {count}/{max}
          </span>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
            onClick={() => {
              onClose();
              onOpenFolder();
            }}
          >
            <FolderOpen className="size-3.5" aria-hidden="true" />
            <span>Open Workspace Folder</span>
          </button>
          <button
            type="button"
            className="inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-3 py-1.5 font-medium text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-white"
            onClick={() => {
              onClose();
              onRestartWorkspace();
            }}
          >
            <RefreshCw className="size-3.5" aria-hidden="true" />
            <span>{external ? 'Reconnect' : 'Restart Engine'}</span>
          </button>
        </div>
      </section>

      <section className="space-y-2">
        <h3 className="font-semibold text-slate-800 dark:text-slate-100">
          Recent Workspaces ({inactive.length})
        </h3>
        {error && (
          <p role="alert" className="rounded-md border border-amber-300 bg-amber-50 p-2 text-amber-900 [overflow-wrap:anywhere] dark:border-amber-800 dark:bg-amber-950/60 dark:text-amber-200">
            {error}
          </p>
        )}
        {inactive.length === 0 ? (
          <p className="rounded-lg border border-slate-200 bg-white p-3 text-[11px] text-slate-500 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-400">
            No other workspaces.
          </p>
        ) : (
          <ul className="space-y-1.5">
            {inactive.map((item) => (
              <li
                key={item.instance_id}
                className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white p-2.5 dark:border-slate-700 dark:bg-slate-900"
              >
                <div className="min-w-0 flex-1" title={item.path}>
                  <p className="truncate font-medium text-slate-900 dark:text-slate-100">{item.label}</p>
                  <p className="truncate font-mono text-[11px] text-slate-500 dark:text-slate-400">{item.path}</p>
                </div>
                <button
                  type="button"
                  aria-label={`Remove ${item.label} from recent workspaces`}
                  title="Remove from recent workspaces"
                  disabled={pending !== null}
                  className="rounded-md p-1.5 text-slate-500 hover:bg-rose-50 hover:text-rose-700 disabled:opacity-50 dark:text-slate-400 dark:hover:bg-rose-950/60 dark:hover:text-rose-300"
                  onClick={() => void remove(item.instance_id)}
                >
                  {pending === item.instance_id
                    ? <LoaderCircle className="size-3.5 motion-safe:animate-spin" aria-hidden="true" />
                    : <Trash2 className="size-3.5" aria-hidden="true" />}
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function WorkspaceActions({
  workspace, onOpenFolder, onRestartWorkspace, onRemoveRecent,
}: WorkspaceActionsProps) {
  const panelId = useId();
  const container = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { managed_count: count, max_managed: max } = workspace.sidecar_summary;
  const external = workspace.mode === 'attached_external';
  const mode = external ? 'External' : 'Managed';
  const inactive = workspace.recent_workspaces.filter((r) => r.instance_id !== workspace.instance_id);

  useEffect(() => {
    if (!expanded) return;
    const dismiss = (event: PointerEvent) => {
      if (!container.current?.contains(event.target as Node)) setExpanded(false);
    };
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, [expanded]);

  async function remove(id: string) {
    if (pending) return;
    setPending(id);
    setError(null);
    try {
      await onRemoveRecent(id);
    } catch (err) {
      setError(normalizeDesktopError(err).message);
    } finally {
      setPending(null);
    }
  }

  return (
    <div className="desktop-workspace-actions flex items-center gap-1 whitespace-nowrap text-[11px]" data-testid="desktop-workspace-actions">
      <button
        type="button"
        aria-label="Open Workspace Folder"
        title="Open Workspace Folder"
        className="inline-flex h-7 items-center gap-1.5 rounded-md px-1.5 font-medium text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
        onClick={onOpenFolder}
      >
        <FolderOpen className="size-3.5" aria-hidden="true" />
        <span className="hidden xl:inline">Open Folder</span>
      </button>
      <div
        ref={container}
        className="relative"
        onBlur={(event) => {
          if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) {
            setExpanded(false);
          }
        }}
        onKeyDown={(event) => {
          if (expanded && event.key === 'Escape') {
            event.preventDefault();
            setExpanded(false);
            toggle.current?.focus();
          }
        }}
      >
        <button
          ref={toggle}
          type="button"
          data-testid="desktop-engine-badge"
          aria-label={`Workspace controls, ${mode} engine, ${count} of ${max} managed`}
          title={`${workspace.path} · ${count}/${max} managed engines`}
          aria-expanded={expanded}
          aria-controls={expanded ? panelId : undefined}
          onClick={() => setExpanded(!expanded)}
          className="inline-flex h-7 items-center gap-1.5 rounded-md border border-slate-200 bg-slate-50 px-2 font-medium text-slate-700 hover:border-slate-300 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:border-slate-600 dark:hover:bg-slate-700"
        >
          <Server className="size-3.5 text-teal-700 dark:text-teal-400" aria-hidden="true" />
          {mode}
          <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">{count}/{max}</span>
          <ChevronDown aria-hidden="true" className={expanded ? 'size-3 rotate-180' : 'size-3'} />
        </button>

        {expanded && (
          <section
            id={panelId}
            aria-label="Workspace controls"
            className="absolute top-full right-0 z-50 mt-2 w-80 max-w-[80vw] overflow-hidden rounded-xl border border-slate-200 bg-white text-xs whitespace-normal text-slate-800 shadow-lg dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
          >
            <div className="space-y-1 border-b border-slate-100 p-3 dark:border-slate-800">
              <h2 className="truncate font-semibold">{workspace.label}</h2>
              <p className="truncate font-mono text-[11px] text-slate-500 dark:text-slate-400" title={workspace.path}>
                {workspace.path}
              </p>
              <button
                type="button"
                className="mt-2 flex w-full items-center justify-center gap-1.5 rounded-md border border-slate-200 py-1.5 font-medium hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
                onClick={() => {
                  setExpanded(false);
                  onRestartWorkspace();
                }}
              >
                <RefreshCw className="size-3.5" aria-hidden="true" />
                {external ? 'Reconnect' : 'Restart Engine'}
              </button>
            </div>

            <div className="p-2">
              <h3 className="px-1 py-1 font-medium text-slate-600 dark:text-slate-300">Recent workspaces</h3>
              {error && (
                <p role="alert" className="my-1 rounded-md bg-amber-50 p-2 text-amber-900 [overflow-wrap:anywhere] dark:bg-amber-950/60 dark:text-amber-200">
                  {error}
                </p>
              )}
              {!inactive.length && <p className="p-1 text-slate-500 dark:text-slate-400">No other workspaces</p>}
              <ul className="max-h-[45vh] overflow-y-auto">
                {inactive.map((item) => (
                  <li key={item.instance_id} className="flex items-center gap-2 rounded-md p-1 hover:bg-slate-50 dark:hover:bg-slate-800">
                    <div className="min-w-0 flex-1" title={item.path}>
                      <p className="truncate font-medium">{item.label}</p>
                      <p className="truncate font-mono text-[11px] text-slate-500 dark:text-slate-400">{item.path}</p>
                    </div>
                    <button
                      type="button"
                      aria-label={`Remove ${item.label} from recent workspaces`}
                      title="Remove from recent workspaces"
                      disabled={pending !== null}
                      className="rounded-md p-1.5 text-slate-500 hover:bg-rose-50 hover:text-rose-700 disabled:opacity-50 dark:text-slate-400 dark:hover:bg-rose-950/60 dark:hover:text-rose-300"
                      onClick={() => void remove(item.instance_id)}
                    >
                      {pending === item.instance_id
                        ? <LoaderCircle className="size-3.5 motion-safe:animate-spin" aria-hidden="true" />
                        : <Trash2 className="size-3.5" aria-hidden="true" />}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
