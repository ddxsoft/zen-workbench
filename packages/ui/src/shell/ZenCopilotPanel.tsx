import { useEffect } from 'react';
import {
  WorkbenchClient,
  type WorkbenchCredentials,
} from '@zen-agent/workbench-sdk';
import { ConnectUnlockView } from '../features/auth/ConnectUnlockView.js';
import type { WorkbenchHostContextChip, WorkbenchHostPlugin } from '../plugins/types.js';
import { useWorkbenchStore } from '../store/workbenchStore.js';

export interface ZenCopilotPanelProps {
  client: WorkbenchClient;
  initialCredentials?: WorkbenchCredentials | null;
  defaultBaseUrl?: string;
  externalScope?: string;
  hostContextChips?: WorkbenchHostContextChip[];
  plugins?: WorkbenchHostPlugin[];
}

/**
 * Compact single-column (380-460px) embedded Copilot shell for downstream
 * domain studios (in-page React import or top-level `/embed` WebView window;
 * never `<iframe>`, preserving `X-Frame-Options: DENY` and `frame-ancestors 'none'`).
 */
export function ZenCopilotPanel({
  client,
  initialCredentials,
  defaultBaseUrl = '/api/workbench/v1',
  externalScope,
  hostContextChips = [],
}: ZenCopilotPanelProps) {
  const connected = useWorkbenchStore((s) => s.connected);
  const authNotice = useWorkbenchStore((s) => s.authNotice);
  const initClient = useWorkbenchStore((s) => s.initClient);
  const connectWithCredentials = useWorkbenchStore((s) => s.connectWithCredentials);

  useEffect(() => {
    initClient(client);
    if (initialCredentials) {
      void connectWithCredentials(initialCredentials);
    }
  }, [client, initialCredentials, initClient, connectWithCredentials]);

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
    <div
      data-testid="zen-copilot-panel"
      className="mx-auto flex h-screen w-full max-w-[460px] min-w-[360px] flex-col border-x border-slate-200 bg-white text-slate-900"
    >
      <header className="flex items-center justify-between border-b border-slate-200 px-3 py-2 text-xs font-semibold">
        <span>Zen Copilot</span>
        {externalScope && (
          <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] font-normal text-slate-600">
            scope:{externalScope}
          </span>
        )}
      </header>
      {hostContextChips.length > 0 && (
        <div className="flex flex-wrap gap-1 border-b border-slate-100 bg-slate-50 px-3 py-1.5">
          {hostContextChips.map((chip) => (
            <span
              key={chip.id}
              className="rounded-full bg-slate-200/80 px-2 py-0.5 text-[10px] text-slate-700"
            >
              {chip.label}
              {chip.value ? `: ${chip.value}` : ''}
            </span>
          ))}
        </div>
      )}
      <div className="flex-1 overflow-y-auto p-3 text-xs text-slate-600">
        Compact Copilot Workspace
      </div>
    </div>
  );
}
