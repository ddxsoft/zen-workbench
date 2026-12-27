import { useEffect } from 'react';
import {
  AgentInstanceRegistry,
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
import { WorkbenchHeader } from '../features/header/WorkbenchHeader.js';
import { LiveMultiHandleStrip } from '../features/live-runs/LiveMultiHandleStrip.js';
import { McpPanel } from '../features/mcp/McpPanel.js';
import { OpsAndMetricsPanel } from '../features/ops/OpsAndMetricsPanel.js';
import { SessionSidebar } from '../features/sessions/SessionSidebar.js';
import { RunsAndArtifactsPanel } from '../features/shell-programs/RunsAndArtifactsPanel.js';
import { SkillsPanel } from '../features/skills/SkillsPanel.js';
import { StagePillBar } from '../features/stages/StagePillBar.js';
import type { WorkbenchHostPlugin } from '../plugins/types.js';
import { useWorkbenchStore } from '../store/workbenchStore.js';

export interface ZenWorkbenchAppProps {
  client: WorkbenchClient;
  registry?: AgentInstanceRegistry;
  initialCredentials?: WorkbenchCredentials | null;
  defaultBaseUrl?: string;
  plugins?: WorkbenchHostPlugin[];
}

const BUILTIN_TABS = [
  { id: 'files', label: 'Files' },
  { id: 'runs', label: 'Runs' },
  { id: 'skills', label: 'Skills' },
  { id: 'mcp', label: 'MCP' },
  { id: 'memory', label: 'Memory & Ops' },
] as const;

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
  const stopEventStream = useWorkbenchStore((s) => s.stopEventStream);
  const activeSessionId = useWorkbenchStore((s) => s.activeSessionId);
  const pendingApprovals = useWorkbenchStore((s) => s.pendingApprovals);
  const pendingInteraction = useWorkbenchStore((s) => s.pendingInteraction);
  const activeStopDirective = useWorkbenchStore((s) => s.streamState.activeStopDirective);
  const inspectorOpen = useWorkbenchStore((s) => s.inspectorOpen);
  const activeInspectorTab = useWorkbenchStore((s) => s.activeInspectorTab);
  const setActiveInspectorTab = useWorkbenchStore((s) => s.setActiveInspectorTab);

  useEffect(() => {
    initClient(client, registry);
    if (initialCredentials) {
      void connectWithCredentials(initialCredentials);
    }
    return () => {
      stopEventStream();
    };
  }, [client, registry, initialCredentials, initClient, connectWithCredentials, stopEventStream]);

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

  const pluginTabs = plugins.flatMap((p) => p.inspectorTabs ?? []);

  return (
    <div className="flex h-screen flex-col bg-slate-50 text-slate-900">
      <WorkbenchHeader plugins={plugins} />

      {bannerError && (
        <div
          role="alert"
          className="flex items-center justify-between border-b border-rose-200 bg-rose-50 px-4 py-1.5 text-xs text-rose-800"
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
        <SessionSidebar plugins={plugins} />

        <main className="flex min-w-0 flex-1 flex-col bg-slate-50">
          <StagePillBar />

          {(activeStopDirective || pendingApprovals.length > 0 || pendingInteraction?.interaction) && (
            <div className="space-y-2 border-b border-slate-200 bg-white px-4 py-2.5">
              {activeStopDirective && (
                <StopDirectiveBanner
                  directive={activeStopDirective}
                  onInspectRun={() => setActiveInspectorTab('runs')}
                />
              )}
              <ApprovalQueue approvals={pendingApprovals} />
              {activeSessionId && (
                <InteractionCard sessionId={activeSessionId} pending={pendingInteraction} />
              )}
            </div>
          )}

          <ChatTimeline plugins={plugins} />
          <LiveMultiHandleStrip onOpenInspector={() => setActiveInspectorTab('runs')} />
          <TurnComposer />
        </main>

        {inspectorOpen && (
          <aside className="flex w-88 shrink-0 flex-col border-l border-slate-200 bg-white">
            <div className="flex overflow-x-auto border-b border-slate-200 px-2 pt-1.5 text-[11px]">
              {BUILTIN_TABS.map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveInspectorTab(tab.id)}
                  className={`whitespace-nowrap border-b-2 px-2.5 py-1.5 font-medium ${
                    activeInspectorTab === tab.id
                      ? 'border-slate-900 text-slate-900'
                      : 'border-transparent text-slate-500 hover:text-slate-800'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
              {pluginTabs.map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveInspectorTab(tab.id)}
                  className={`whitespace-nowrap border-b-2 px-2.5 py-1.5 font-medium ${
                    activeInspectorTab === tab.id
                      ? 'border-slate-900 text-slate-900'
                      : 'border-transparent text-slate-500 hover:text-slate-800'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto">
              {activeInspectorTab === 'files' && <ReadonlyFilesPanel />}
              {activeInspectorTab === 'runs' && <RunsAndArtifactsPanel />}
              {activeInspectorTab === 'skills' && <SkillsPanel />}
              {activeInspectorTab === 'mcp' && <McpPanel />}
              {activeInspectorTab === 'memory' && (
                <OpsAndMetricsPanel
                  defaultExternalScope={plugins.find((p) => p.externalScope)?.externalScope}
                />
              )}
              {!BUILTIN_TABS.some((t) => t.id === activeInspectorTab) &&
                (() => {
                  const found = pluginTabs.find((t) => t.id === activeInspectorTab);
                  return found ? found.render({ sessionId: activeSessionId }) : null;
                })()}
            </div>
          </aside>
        )}
      </div>
    </div>
  );
}
