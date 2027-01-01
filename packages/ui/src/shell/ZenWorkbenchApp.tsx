import { useEffect, useState } from 'react';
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
import { SettingsDialog } from '../features/settings/SettingsDialog.js';
import { RunsAndArtifactsPanel } from '../features/shell-programs/RunsAndArtifactsPanel.js';
import { SkillsPanel } from '../features/skills/SkillsPanel.js';
import { StagePillBar } from '../features/stages/StagePillBar.js';
import type { WorkbenchHostPlugin } from '../plugins/types.js';
import {
  applyDocumentPreferences,
  subscribeSystemTheme,
  usePreferencesStore,
} from '../store/preferencesStore.js';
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
  const openSettings = useWorkbenchStore((s) => s.openSettings);
  const closeSettings = useWorkbenchStore((s) => s.closeSettings);

  const preferences = usePreferencesStore((s) => s.preferences);
  const resolvedTheme = usePreferencesStore((s) => s.resolvedTheme);
  const syncSystemTheme = usePreferencesStore((s) => s.syncSystemTheme);
  const [portal, setPortal] = useState<HTMLDivElement | null>(null);

  useEffect(() => {
    applyDocumentPreferences(preferences, resolvedTheme);
  }, [preferences, resolvedTheme]);

  useEffect(() => subscribeSystemTheme(syncSystemTheme), [syncSystemTheme]);

  useEffect(() => {
    if (!connected) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        !event.shiftKey &&
        event.key === ','
      ) {
        event.preventDefault();
        if (useWorkbenchStore.getState().settingsOpen) closeSettings();
        else openSettings();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [connected, openSettings, closeSettings]);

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
      <div
        data-zen-theme={resolvedTheme}
        data-zen-density={preferences.density}
        data-zen-font-size={preferences.fontSize}
        className="zen-workbench-root"
      >
        <ConnectUnlockView
          defaultBaseUrl={defaultBaseUrl}
          allowCustomBaseUrl={client.transport.supportsCrossPortInstances}
          notice={authNotice}
          onConnect={connectWithCredentials}
        />
      </div>
    );
  }

  const pluginTabs = plugins.flatMap((p) => p.inspectorTabs ?? []);

  return (
    <div
      ref={setPortal}
      data-zen-theme={resolvedTheme}
      data-zen-density={preferences.density}
      data-zen-font-size={preferences.fontSize}
      className="zen-workbench-root flex h-screen flex-col bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100"
    >
      <WorkbenchHeader plugins={plugins} />

      {bannerError && (
        <div
          role="alert"
          className="flex items-center justify-between border-b border-rose-200 bg-rose-50 px-4 py-1.5 text-xs text-rose-800 dark:border-rose-900 dark:bg-rose-950/60 dark:text-rose-200"
        >
          <span>{bannerError}</span>
          <button
            type="button"
            onClick={dismissBannerError}
            className="rounded px-2 py-0.5 text-[11px] font-medium hover:bg-rose-100 dark:hover:bg-rose-900/60"
          >
            Dismiss
          </button>
        </div>
      )}

      <div className="flex min-h-0 flex-1">
        <SessionSidebar plugins={plugins} portalContainer={portal} />

        <main className="flex min-w-0 flex-1 flex-col bg-slate-50 dark:bg-slate-950">
          <StagePillBar />

          {(activeStopDirective || pendingApprovals.length > 0 || pendingInteraction?.interaction) && (
            <div className="space-y-2 border-b border-slate-200 bg-white px-4 py-2.5 dark:border-slate-800 dark:bg-slate-900">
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
          <aside className="flex w-88 shrink-0 flex-col border-l border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
            <div className="flex overflow-x-auto border-b border-slate-200 px-2 pt-1.5 text-[11px] dark:border-slate-800">
              {BUILTIN_TABS.map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveInspectorTab(tab.id)}
                  className={`whitespace-nowrap border-b-2 px-2.5 py-1.5 font-medium ${
                    activeInspectorTab === tab.id
                      ? 'border-slate-900 text-slate-900 dark:border-slate-100 dark:text-slate-100'
                      : 'border-transparent text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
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
                      ? 'border-slate-900 text-slate-900 dark:border-slate-100 dark:text-slate-100'
                      : 'border-transparent text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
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

      <SettingsDialog plugins={plugins} portalContainer={portal} />
    </div>
  );
}
