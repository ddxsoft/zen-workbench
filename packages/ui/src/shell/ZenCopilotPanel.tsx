import { useLayoutEffect, useRef, useState } from 'react';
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
import { resolveTheme, usePreferencesStore, type ThemeMode } from '../store/preferencesStore.js';
import { useWorkbenchStore, type EmbeddedSessionOptions } from '../store/workbenchStore.js';

export interface ZenCopilotPanelProps extends EmbeddedSessionOptions {
  embedded?: boolean;
  className?: string;
  theme?: ThemeMode;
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
  embedded = false,
  className = '',
  theme,
  ...hostOptions
}: ZenCopilotPanelProps) {
  const options = useRef(hostOptions);
  useLayoutEffect(() => {
    options.current = hostOptions;
  });
  const connected = useWorkbenchStore((s) => s.connected);
  const authNotice = useWorkbenchStore((s) => s.authNotice);
  const bannerError = useWorkbenchStore((s) => s.bannerError);
  const dismissBannerError = useWorkbenchStore((s) => s.dismissBannerError);
  const initClient = useWorkbenchStore((s) => s.initClient);
  const connectWithCredentials = useWorkbenchStore((s) => s.connectWithCredentials);
  const stopEventStream = useWorkbenchStore((s) => s.stopEventStream);
  const sessions = useWorkbenchStore((s) => s.sessions);
  const activeSessionId = useWorkbenchStore((s) => s.activeSessionId);
  const activeSession = useWorkbenchStore((s) => s.activeSession);
  const missing = useWorkbenchStore((s) => s.sessionMissing);
  const detach = useWorkbenchStore((s) => s.detachSession);
  const streamReady = useWorkbenchStore((s) => !s.activeSessionId || s.sseStatus === 'connected');
  const selectSession = useWorkbenchStore((s) => s.selectSession);
  const pendingApprovals = useWorkbenchStore((s) => s.pendingApprovals);
  const pendingInteraction = useWorkbenchStore((s) => s.pendingInteraction);
  const activeStopDirective = useWorkbenchStore((s) => s.streamState.activeStopDirective);
  const storeResolvedTheme = usePreferencesStore((s) => s.resolvedTheme);
  const systemPrefersDark = usePreferencesStore((s) => s.systemPrefersDark);
  const resolvedTheme = theme ? resolveTheme(theme, systemPrefersDark) : storeResolvedTheme;
  const [drawerTab, setDrawerTab] = useState<'files' | 'runs' | null>(null);

  const [portal, setPortal] = useState<HTMLDivElement | null>(null);
  const scope = embedded ? externalScope : undefined;
  useLayoutEffect(() => {
    if (embedded) useWorkbenchStore.setState(useWorkbenchStore.getInitialState());
    initClient(client, undefined, embedded ? () => options.current : undefined);
    const creds = initialCredentials ?? (embedded ? client.transport.getCredentials() : null);
    if (creds) void connectWithCredentials(creds);
    return () => {
      stopEventStream();
      if (embedded) useWorkbenchStore.setState(useWorkbenchStore.getInitialState());
    };
  }, [client, initialCredentials, embedded, scope, initClient, connectWithCredentials, stopEventStream]);

  const interrupted = activeSession?.lifecycle_state === 'INTERRUPTED';
  const available = !embedded || (connected && streamReady && !missing && !interrupted);
  const canSubmit = available && (!embedded || hostOptions.canSubmit !== false);
  const layout = embedded
    ? 'flex h-full min-h-0 w-full flex-col'
    : 'mx-auto flex h-screen w-full max-w-[460px] min-w-[360px] flex-col border-x border-slate-200 dark:border-slate-800';
  const panelClass = `zen-workbench-root ${layout} bg-white text-slate-900 dark:bg-slate-900 dark:text-slate-100 ${className}`.trim();

  if (embedded && !connected && !activeSession) {
    return (
      <div data-testid="zen-copilot-panel" data-zen-theme={resolvedTheme} className={panelClass}>
        <div className="m-auto space-y-2 p-4 text-center text-sm">
          {authNotice && <p role="alert">{authNotice}</p>}
          <button
            type="button"
            className="rounded border border-slate-300 px-3 py-1 dark:border-slate-600 dark:hover:bg-slate-800"
            onClick={() => void connectWithCredentials(initialCredentials ?? client.transport.getCredentials())}
          >
            Reconnect
          </button>
        </div>
      </div>
    );
  }

  if (!embedded && !connected) {
    return (
      <div data-zen-theme={resolvedTheme} className="zen-workbench-root">
        <ConnectUnlockView
          defaultBaseUrl={defaultBaseUrl}
          allowCustomBaseUrl={client.transport.supportsCrossPortInstances}
          notice={authNotice}
          onConnect={connectWithCredentials}
        />
      </div>
    );
  }

  return (
    <div
      ref={setPortal}
      data-testid="zen-copilot-panel"
      data-zen-theme={resolvedTheme}
      className={panelClass}
    >
      <header className="flex items-center justify-between gap-2 border-b border-slate-200 px-3 py-2 text-xs dark:border-slate-800">
        <span className="font-semibold">Zen Copilot</span>
        <div className="flex items-center gap-1.5">
          {!embedded && sessions.length > 0 && (
            <select
              aria-label="Active Session"
              value={activeSessionId ?? ''}
              onChange={(e) => void selectSession(e.target.value)}
              className="max-w-36 rounded border border-slate-300 bg-white px-1.5 py-0.5 text-[11px] dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
            >
              {sessions.map((s) => (
                <option key={s.session_id} value={s.session_id}>
                  {s.title || s.session_id.slice(0, 8)}
                </option>
              ))}
            </select>
          )}
          {externalScope && (
            <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-600 dark:bg-slate-800 dark:text-slate-300">
              scope:{externalScope}
            </span>
          )}
          <button
            type="button"
            aria-label={embedded ? 'Open Program Runs' : 'Open Files & Runs Drawer'}
            onClick={() => setDrawerTab(embedded ? 'runs' : 'files')}
            className="rounded p-1 text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            <FolderOpen className="h-3.5 w-3.5" />
          </button>
        </div>
      </header>

      {hostContextChips.length > 0 && (
        <div className="flex flex-wrap gap-1 border-b border-slate-100 bg-slate-50 px-3 py-1.5 dark:border-slate-800 dark:bg-slate-950/60">
          {hostContextChips.map((chip) => (
            <span
              key={chip.id}
              className="rounded-full bg-slate-200/80 px-2 py-0.5 text-[10px] text-slate-700 dark:bg-slate-800 dark:text-slate-300"
            >
              {chip.label}
              {chip.value ? `: ${chip.value}` : ''}
            </span>
          ))}
        </div>
      )}

      {!embedded && <StagePillBar />}
      {embedded && (missing || interrupted) && (
        <div className="space-y-2 border-b p-3 text-xs dark:border-slate-800">
          <p role="status">{missing ? '原会话已失效。' : '会话已中断，历史记录仅供查看。'}</p>
          <button type="button" className="rounded border px-2 py-1 dark:border-slate-600" onClick={detach}>解除绑定并开始新会话</button>
        </div>
      )}
      {embedded && !connected && (
        <div className="flex items-center justify-between gap-2 p-3 text-xs">
          <p role="alert">{authNotice ?? '连接已断开。'}</p>
          <button type="button" onClick={() => void connectWithCredentials(initialCredentials ?? client.transport.getCredentials())}>
            Reconnect
          </button>
        </div>
      )}

      {bannerError && (
        <div
          role="alert"
          className="flex items-center justify-between border-b border-rose-200 bg-rose-50 px-3 py-1.5 text-[11px] text-rose-800 dark:border-rose-900 dark:bg-rose-950/60 dark:text-rose-200"
        >
          <span className="truncate">{bannerError}</span>
          <button
            type="button"
            onClick={dismissBannerError}
            className="ml-2 shrink-0 rounded px-1.5 py-0.5 font-medium hover:bg-rose-100 dark:hover:bg-rose-900/60"
          >
            Dismiss
          </button>
        </div>
      )}

      {(activeStopDirective || pendingApprovals.length > 0 || pendingInteraction?.interaction) && (
        <div className="space-y-2 border-b border-slate-200 bg-slate-50 px-3 py-2 dark:border-slate-800 dark:bg-slate-950/60">
          {activeStopDirective && <StopDirectiveBanner directive={activeStopDirective} />}
          <fieldset disabled={!available} className="m-0 min-w-0 border-0 p-0">
            <ApprovalQueue approvals={pendingApprovals} onceOnly={embedded} canApprove={canSubmit && (hostOptions.canApprove ?? true)} />
          </fieldset>
          {activeSessionId && pendingInteraction?.interaction && (
            <fieldset disabled={!canSubmit} className="m-0 min-w-0 border-0 p-0">
              <InteractionCard sessionId={activeSessionId} pending={pendingInteraction} />
            </fieldset>
          )}
        </div>
      )}

      <ChatTimeline plugins={plugins} />
      <LiveMultiHandleStrip onOpenInspector={() => setDrawerTab('runs')} />
      <TurnComposer key={scope} embedded={embedded} canSubmit={canSubmit} />

      <Dialog.Root open={drawerTab !== null} onOpenChange={(open) => !open && setDrawerTab(null)}>
        <Dialog.Portal container={portal}>
          <Dialog.Overlay data-testid="copilot-overlay" className="fixed inset-0 bg-slate-900/30 dark:bg-slate-950/60" />
          <Dialog.Content
            aria-describedby={undefined}
            className="fixed right-0 top-0 flex h-full w-full max-w-md flex-col bg-white shadow-xl dark:bg-slate-900 dark:text-slate-100"
          >
            <Dialog.Title className="sr-only">{embedded ? 'Program Runs' : 'Files and Runs'}</Dialog.Title>
            <div className="flex items-center justify-between border-b border-slate-200 px-3 py-2 text-xs dark:border-slate-800">
              {embedded ? <span>Program Runs</span> : (
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setDrawerTab('files')}
                    className={`font-medium ${drawerTab === 'files' ? 'text-slate-900 underline dark:text-slate-100' : 'text-slate-500 dark:text-slate-400'}`}
                  >
                    Files
                  </button>
                  <button
                    type="button"
                    onClick={() => setDrawerTab('runs')}
                    className={`font-medium ${drawerTab === 'runs' ? 'text-slate-900 underline dark:text-slate-100' : 'text-slate-500 dark:text-slate-400'}`}
                  >
                    Runs & Artifacts
                  </button>
                </div>
              )}
              <Dialog.Close asChild>
                <button type="button" aria-label="Close Drawer" className="rounded p-1 hover:bg-slate-100 dark:hover:bg-slate-800">
                  <X className="h-3.5 w-3.5" />
                </button>
              </Dialog.Close>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto">
              {!embedded && drawerTab === 'files' && <ReadonlyFilesPanel />}
              {drawerTab === 'runs' && <RunsAndArtifactsPanel />}
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}
