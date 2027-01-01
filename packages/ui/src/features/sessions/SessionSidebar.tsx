import { Fragment, useState } from 'react';
import { MessageSquare, Plus } from 'lucide-react';
import type { WorkbenchHostPlugin } from '../../plugins/types.js';
import { useWorkbenchStore } from '../../store/workbenchStore.js';
import { ContextPanel } from '../context/ContextPanel.js';

export interface SessionSidebarProps {
  plugins?: WorkbenchHostPlugin[];
  portalContainer?: HTMLElement | null;
}

export function SessionSidebar({ plugins = [], portalContainer }: SessionSidebarProps) {
  const sessions = useWorkbenchStore((s) => s.sessions);
  const activeSessionId = useWorkbenchStore((s) => s.activeSessionId);
  const selectSession = useWorkbenchStore((s) => s.selectSession);
  const createSession = useWorkbenchStore((s) => s.createSession);
  const [creating, setCreating] = useState(false);

  const handleCreate = async () => {
    setCreating(true);
    try {
      await createSession();
    } finally {
      setCreating(false);
    }
  };

  return (
    <aside className="flex w-60 shrink-0 flex-col border-r border-slate-200 bg-white text-xs dark:border-slate-800 dark:bg-slate-900">
      <div className="flex items-center justify-between border-b border-slate-200 px-3 py-2 dark:border-slate-800">
        <span className="font-semibold text-slate-700 dark:text-slate-200">Sessions</span>
        <button
          type="button"
          disabled={creating}
          onClick={() => void handleCreate()}
          className="inline-flex items-center gap-1 rounded-md bg-slate-900 px-2 py-1 text-[11px] font-medium text-white hover:bg-slate-800 disabled:opacity-50 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-white"
        >
          <Plus className="h-3 w-3" />
          <span>New</span>
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-2 space-y-1">
        {sessions.length === 0 && (
          <p className="px-2 py-4 text-center text-[11px] text-slate-400 dark:text-slate-500">
            No sessions yet. Click New to start.
          </p>
        )}
        {sessions.map((session) => {
          const isActive = session.session_id === activeSessionId;
          const busy =
            session.latest_task_lifecycle_state === 'executing' ||
            session.latest_task_lifecycle_state === 'waiting_tool' ||
            session.latest_task_lifecycle_state === 'waiting_approval';
          return (
            <Fragment key={session.session_id}>
              <button
                type="button"
                onClick={() => void selectSession(session.session_id)}
                className={`flex w-full items-center justify-between rounded-md px-2.5 py-2 text-left transition ${
                  isActive
                    ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                    : 'text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
                }`}
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  <MessageSquare className="h-3.5 w-3.5 shrink-0 opacity-70" />
                  <span className="truncate font-medium">
                    {session.title || session.session_id.slice(0, 8)}
                  </span>
                </span>
                {busy && (
                  <span
                    title={session.latest_task_lifecycle_state ?? 'running'}
                    className="h-2 w-2 shrink-0 animate-pulse rounded-full bg-amber-400"
                  />
                )}
              </button>
              {isActive && <ContextPanel sessionId={session.session_id} portalContainer={portalContainer} />}
            </Fragment>
          );
        })}
      </div>

      {plugins.some((p) => (p.navItems?.length ?? 0) > 0) && (
        <div className="border-t border-slate-200 p-2 space-y-1 dark:border-slate-800">
          {plugins.flatMap((plugin) =>
            (plugin.navItems ?? []).map((item) => (
              <button
                key={`${plugin.id}:${item.id}`}
                type="button"
                onClick={item.onSelect}
                className="flex w-full items-center gap-1.5 rounded-md px-2.5 py-1.5 text-left text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                {item.icon}
                <span className="truncate">{item.label}</span>
              </button>
            ))
          )}
        </div>
      )}
    </aside>
  );
}
