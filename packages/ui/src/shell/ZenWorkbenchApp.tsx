import { useEffect } from 'react';
import {
  AgentInstanceRegistry,
  WorkbenchClient,
  type WorkbenchCredentials,
} from '@zen-agent/workbench-sdk';
import { ConnectUnlockView } from '../features/auth/ConnectUnlockView.js';
import type { WorkbenchHostPlugin } from '../plugins/types.js';
import { useWorkbenchStore } from '../store/workbenchStore.js';

export interface ZenWorkbenchAppProps {
  client: WorkbenchClient;
  registry?: AgentInstanceRegistry;
  initialCredentials?: WorkbenchCredentials | null;
  defaultBaseUrl?: string;
  plugins?: WorkbenchHostPlugin[];
}

/**
 * Full three-pane personal workbench shell (`/` route).
 * Tasks 9–11 wire Header, Sessions, Stage Pill Bar, Stop-Directive Banner,
 * Approvals/Interactions, Streaming Chat, Live Multi-Handle Strip, and 5 Inspector Tabs.
 */
export function ZenWorkbenchApp({
  client,
  registry,
  initialCredentials,
  defaultBaseUrl = '/api/workbench/v1',
  plugins = [],
}: ZenWorkbenchAppProps) {
  const connected = useWorkbenchStore((s) => s.connected);
  const authNotice = useWorkbenchStore((s) => s.authNotice);
  const bannerError = useWorkbenchStore((s) => s.bannerError);
  const dismissBannerError = useWorkbenchStore((s) => s.dismissBannerError);
  const initClient = useWorkbenchStore((s) => s.initClient);
  const connectWithCredentials = useWorkbenchStore((s) => s.connectWithCredentials);
  const capabilities = useWorkbenchStore((s) => s.capabilities);

  useEffect(() => {
    initClient(client, registry);
    if (initialCredentials) {
      void connectWithCredentials(initialCredentials);
    }
  }, [client, registry, initialCredentials, initClient, connectWithCredentials]);

  if (!connected) {
    return (
      <ConnectUnlockView
        defaultBaseUrl={defaultBaseUrl}
        allowCustomBaseUrl={client.transport.supportsCrossPortInstances}
        notice={authNotice}
        onConnect={connectWithCredentials}
      />
    );
  }

  return (
    <div className="flex h-screen flex-col bg-slate-50 text-slate-900">
      <header className="flex h-12 shrink-0 items-center justify-between border-b border-slate-200 bg-white px-4">
        <div className="flex items-center gap-2 text-sm font-semibold">
          <span>Zen Workbench</span>
          {capabilities && (
            <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] font-normal text-slate-600">
              {capabilities.edition}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          {plugins.map((plugin) =>
            plugin.headerActions ? <div key={plugin.id}>{plugin.headerActions()}</div> : null
          )}
        </div>
      </header>

      {bannerError && (
        <div
          role="alert"
          className="flex items-center justify-between bg-rose-50 px-4 py-1.5 text-xs text-rose-800 border-b border-rose-200"
        >
          <span>{bannerError}</span>
          <button
            type="button"
            onClick={dismissBannerError}
            className="rounded px-2 py-0.5 text-[11px] font-medium hover:bg-rose-100"
          >
            Dismiss
          </button>
        </div>
      )}

      <div className="flex min-h-0 flex-1">
        <aside className="w-60 shrink-0 border-r border-slate-200 bg-white p-3 text-xs text-slate-600">
          Sessions sidebar
        </aside>
        <main className="flex min-w-0 flex-1 flex-col p-4 text-sm">
          Main workspace ready
        </main>
        <aside className="w-80 shrink-0 border-l border-slate-200 bg-white p-3 text-xs text-slate-600">
          Inspector
        </aside>
      </div>
    </div>
  );
}
