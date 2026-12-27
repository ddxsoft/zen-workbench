import { useEffect, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { FolderOpen, X } from 'lucide-react';
import {
  WorkbenchClient,
  type WorkbenchCredentials,
} from '@zen-agent/workbench-sdk';
import { ApprovalQueue } from '../features/approvals/ApprovalQueue.js';
import { InteractionCard } from '../features/approvals/InteractionCard.js';
import { StopDirectiveBanner } from '../features/approvals/StopDirectiveBanner.js';
import { ConnectUnlockView } from '../features/auth/ConnectUnlockView.js';
import { ChatTimeline } from '../features/chat/ChatTimeline.js';
import { TurnComposer } from '../features/chat/TurnComposer.js';
import { ReadonlyFilesPanel } from '../features/files/ReadonlyFilesPanel.js';
import { LiveMultiHandleStrip } from '../features/live-runs/LiveMultiHandleStrip.js';
import { RunsAndArtifactsPanel } from '../features/shell-programs/RunsAndArtifactsPanel.js';
import { StagePillBar } from '../features/stages/StagePillBar.js';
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

export function ZenCopilotPanel({
  client,
  initialCredentials,
  defaultBaseUrl = '/api/workbench/v1',
  externalScope,
  hostContextChips = [],
  plugins = [],
}: ZenCopilotPanelProps) {
  const connected = useWorkbenchStore((s) => s.connected);
  const authNotice = useWorkbenchStore((s) => s.authNotice);
  const bannerError = useWorkbenchStore((s) => s.bannerError);
  const dismissBannerError = useWorkbenchStore((s) => s.dismissBannerError);
  const initClient = useWorkbenchStore((s) => s.initClient);
  const connectWithCredentials = useWorkbenchStore((s) => s.connectWithCredentials);
  const stopEventStream = useWorkbenchStore((s) => s.stopEventStream);
  const sessions = useWorkbenchStore((s) => s.sessions);
  const activeSessionId = useWorkbenchStore((s) => s.activeSessionId);
  const selectSession = useWorkbenchStore((s) => s.selectSession);
  const pendingApprovals = useWorkbenchStore((s) => s.pendingApprovals);
  const pendingInteraction = useWorkbenchStore((s) => s.pendingInteraction);
  const activeStopDirective = useWorkbenchStore((s) => s.streamState.activeStopDirective);
  const [drawerTab, setDrawerTab] = useState<'files' | 'runs' | null>(null);

  useEffect(() => {
    initClient(client);
    if (initialCredentials) {
      void connectWithCredentials(initialCredentials);
    }
    return () => {
      stopEventStream();
    };
  }, [client, initialCredentials, initClient, connectWithCredentials, stopEventStream]);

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
      <header className="flex items-center justify-between gap-2 border-b border-slate-200 px-3 py-2 text-xs">
        <span className="font-semibold">Zen Copilot</span>
        <div className="flex items-center gap-1.5">
          {sessions.length > 0 && (
            <select
              aria-label="Active Session"
              value={activeSessionId ?? ''}
              onChange={(e) => void selectSession(e.target.value)}
              className="max-w-36 rounded border border-slate-300 bg-white px-1.5 py-0.5 text-[11px]"
            >
              {sessions.map((s) => (
                <option key={s.session_id} value={s.session_id}>
                  {s.title || s.session_id.slice(0, 8)}
                </option>
              ))}
            </select>
          )}
          {externalScope && (
            <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-600">
              scope:{externalScope}
            </span>
          )}
          <button
            type="button"
            aria-label="Open Files & Runs Drawer"
            onClick={() => setDrawerTab('files')}
            className="rounded p-1 text-slate-600 hover:bg-slate-100"
          >
            <FolderOpen className="h-3.5 w-3.5" />
          </button>
        </div>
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

      <StagePillBar />

      {bannerError && (
        <div
          role="alert"
          className="flex items-center justify-between border-b border-rose-200 bg-rose-50 px-3 py-1.5 text-[11px] text-rose-800"
        >
          <span className="truncate">{bannerError}</span>
          <button
            type="button"
            onClick={dismissBannerError}
            className="ml-2 shrink-0 rounded px-1.5 py-0.5 font-medium hover:bg-rose-100"
          >
            Dismiss
          </button>
        </div>
      )}

      {(activeStopDirective || pendingApprovals.length > 0 || pendingInteraction?.interaction) && (
        <div className="space-y-2 border-b border-slate-200 bg-slate-50 px-3 py-2">
          {activeStopDirective && <StopDirectiveBanner directive={activeStopDirective} />}
          <ApprovalQueue approvals={pendingApprovals} />
          {activeSessionId && (
            <InteractionCard sessionId={activeSessionId} pending={pendingInteraction} />
          )}
        </div>
      )}

      <ChatTimeline plugins={plugins} />
      <LiveMultiHandleStrip onOpenInspector={() => setDrawerTab('runs')} />
      <TurnComposer />

      <Dialog.Root open={drawerTab !== null} onOpenChange={(open) => !open && setDrawerTab(null)}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 bg-slate-900/30" />
          <Dialog.Content className="fixed right-0 top-0 flex h-full w-full max-w-md flex-col bg-white shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-3 py-2 text-xs">
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setDrawerTab('files')}
                  className={`font-medium ${drawerTab === 'files' ? 'text-slate-900 underline' : 'text-slate-500'}`}
                >
                  Files
                </button>
                <button
                  type="button"
                  onClick={() => setDrawerTab('runs')}
                  className={`font-medium ${drawerTab === 'runs' ? 'text-slate-900 underline' : 'text-slate-500'}`}
                >
                  Runs & Artifacts
                </button>
              </div>
              <Dialog.Close asChild>
                <button type="button" aria-label="Close Drawer" className="rounded p-1 hover:bg-slate-100">
                  <X className="h-3.5 w-3.5" />
                </button>
              </Dialog.Close>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto">
              {drawerTab === 'files' && <ReadonlyFilesPanel />}
              {drawerTab === 'runs' && <RunsAndArtifactsPanel />}
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}
