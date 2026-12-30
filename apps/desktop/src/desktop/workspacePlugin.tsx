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
  };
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
        className="inline-flex h-7 items-center gap-1.5 rounded-md px-1.5 font-medium text-slate-700 hover:bg-slate-100"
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
          className="inline-flex h-7 items-center gap-1.5 rounded-md border border-slate-200 bg-slate-50 px-2 font-medium text-slate-700 hover:border-slate-300 hover:bg-slate-100"
        >
          <Server className="size-3.5 text-teal-700" aria-hidden="true" />
          {mode}
          <span className="font-mono tabular-nums text-slate-500">{count}/{max}</span>
          <ChevronDown aria-hidden="true" className={expanded ? 'size-3 rotate-180' : 'size-3'} />
        </button>

        {expanded && (
          <section
            id={panelId}
            aria-label="Workspace controls"
            className="absolute top-full right-0 z-50 mt-2 w-80 max-w-[80vw] overflow-hidden rounded-xl border border-slate-200 bg-white text-xs whitespace-normal text-slate-800 shadow-lg"
          >
            <div className="space-y-1 border-b border-slate-100 p-3">
              <h2 className="truncate font-semibold">{workspace.label}</h2>
              <p className="truncate font-mono text-[11px] text-slate-500" title={workspace.path}>
                {workspace.path}
              </p>
              <button
                type="button"
                className="mt-2 flex w-full items-center justify-center gap-1.5 rounded-md border border-slate-200 py-1.5 font-medium hover:bg-slate-50"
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
              <h3 className="px-1 py-1 font-medium text-slate-600">Recent workspaces</h3>
              {error && (
                <p role="alert" className="my-1 rounded-md bg-amber-50 p-2 text-amber-900 [overflow-wrap:anywhere]">
                  {error}
                </p>
              )}
              {!inactive.length && <p className="p-1 text-slate-500">No other workspaces</p>}
              <ul className="max-h-[45vh] overflow-y-auto">
                {inactive.map((item) => (
                  <li key={item.instance_id} className="flex items-center gap-2 rounded-md p-1 hover:bg-slate-50">
                    <div className="min-w-0 flex-1" title={item.path}>
                      <p className="truncate font-medium">{item.label}</p>
                      <p className="truncate font-mono text-[11px] text-slate-500">{item.path}</p>
                    </div>
                    <button
                      type="button"
                      aria-label={`Remove ${item.label} from recent workspaces`}
                      title="Remove from recent workspaces"
                      disabled={pending !== null}
                      className="rounded-md p-1.5 text-slate-500 hover:bg-rose-50 hover:text-rose-700 disabled:opacity-50"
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
