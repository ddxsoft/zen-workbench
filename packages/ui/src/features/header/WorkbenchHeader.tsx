import { useState } from 'react';
import { PanelRightClose, PanelRightOpen, Radio, Shield } from 'lucide-react';
import type { WorkbenchHostPlugin } from '../../plugins/types.js';
import { useWorkbenchStore } from '../../store/workbenchStore.js';

export interface WorkbenchHeaderProps {
  plugins?: WorkbenchHostPlugin[];
}

export function WorkbenchHeader({ plugins = [] }: WorkbenchHeaderProps) {
  const client = useWorkbenchStore((s) => s.client);
  const registry = useWorkbenchStore((s) => s.registry);
  const capabilities = useWorkbenchStore((s) => s.capabilities);
  const providerStatus = useWorkbenchStore((s) => s.providerStatus);
  const providerModels = useWorkbenchStore((s) => s.providerModels);
  const providerProfiles = useWorkbenchStore((s) => s.providerProfiles);
  const activeSession = useWorkbenchStore((s) => s.activeSession);
  const pendingApprovals = useWorkbenchStore((s) => s.pendingApprovals);
  const sseStatus = useWorkbenchStore((s) => s.sseStatus);
  const inspectorOpen = useWorkbenchStore((s) => s.inspectorOpen);
  const setInspectorOpen = useWorkbenchStore((s) => s.setInspectorOpen);
  const connectWithCredentials = useWorkbenchStore((s) => s.connectWithCredentials);
  const refreshCore = useWorkbenchStore((s) => s.refreshCore);
  const refreshActiveSession = useWorkbenchStore((s) => s.refreshActiveSession);
  const reportError = useWorkbenchStore((s) => s.reportError);

  const [switching, setSwitching] = useState(false);

  const instances = client?.transport.supportsCrossPortInstances ? registry.list() : [];
  const activeInstance = client?.transport.supportsCrossPortInstances ? registry.getActive() : null;

  const handleModelChange = async (model: string) => {
    if (!client || !model) return;
    setSwitching(true);
    try {
      await client.switchProviderModel({ model });
      await refreshCore();
    } catch (err) {
      reportError(err, 'Failed to switch model');
    } finally {
      setSwitching(false);
    }
  };

  const handleProfileChange = async (profileName: string) => {
    if (!client || !profileName) return;
    setSwitching(true);
    try {
      await client.switchProviderProfile({ profile_name: profileName });
      await refreshCore();
    } catch (err) {
      reportError(err, 'Failed to switch provider profile');
    } finally {
      setSwitching(false);
    }
  };

  const handlePlanModeToggle = async () => {
    if (!client || !activeSession) return;
    setSwitching(true);
    try {
      await client.setPlanMode(activeSession.session_id, { enabled: !activeSession.plan_mode });
      await refreshActiveSession();
    } catch (err) {
      reportError(err, 'Failed to toggle plan mode');
    } finally {
      setSwitching(false);
    }
  };

  return (
    <header className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-slate-200 bg-white px-3 text-xs">
      <div className="flex min-w-0 items-center gap-2">
        <span className="font-semibold text-slate-900">Zen Workbench</span>
        {instances.length > 0 && (
          <select
            aria-label="Workbench Instance"
            value={activeInstance?.id ?? ''}
            onChange={(e) => {
              const next = registry.setActive(e.target.value);
              void connectWithCredentials(next.credentials);
            }}
            className="rounded border border-slate-300 bg-white px-2 py-1 text-[11px]"
          >
            {instances.map((inst) => (
              <option key={inst.id} value={inst.id}>
                {inst.label}
              </option>
            ))}
          </select>
        )}
        {capabilities && (
          <div className="hidden items-center gap-1 md:flex">
            {capabilities.features.workspace_files && (
              <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-600">
                files
              </span>
            )}
            {capabilities.features.mcp_write && (
              <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] text-emerald-800">
                mcp_write
              </span>
            )}
          </div>
        )}
      </div>

      <div className="flex items-center gap-2">
        {capabilities?.features.provider_control && providerProfiles && providerProfiles.profiles.length > 0 && (
          <select
            aria-label="Provider Profile"
            disabled={switching}
            value={providerProfiles.active_profile_name ?? ''}
            onChange={(e) => void handleProfileChange(e.target.value)}
            className="rounded border border-slate-300 bg-white px-2 py-1 text-[11px]"
          >
            {providerProfiles.profiles.map((p) => (
              <option key={p.profile_name} value={p.profile_name}>
                {p.profile_name} ({p.provider})
              </option>
            ))}
          </select>
        )}

        {capabilities?.features.provider_control && providerModels && providerModels.models.length > 0 && (
          <select
            aria-label="Active Model"
            disabled={switching}
            value={providerStatus?.active_model ?? providerModels.active_model}
            onChange={(e) => void handleModelChange(e.target.value)}
            className="rounded border border-slate-300 bg-white px-2 py-1 text-[11px]"
          >
            {providerModels.models.map((m) => (
              <option key={m.model} value={m.model}>
                {m.display_name || m.model}
              </option>
            ))}
          </select>
        )}

        {activeSession && (
          <button
            type="button"
            disabled={switching}
            onClick={() => void handlePlanModeToggle()}
            className={`rounded-md border px-2 py-1 text-[11px] font-medium ${
              activeSession.plan_mode
                ? 'border-indigo-300 bg-indigo-50 text-indigo-800'
                : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
            }`}
          >
            Plan: {activeSession.plan_mode ? 'ON' : 'OFF'}
          </button>
        )}

        {pendingApprovals.length > 0 && (
          <span
            data-testid="pending-approval-badge"
            className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-900"
          >
            <Shield className="h-3 w-3" />
            {pendingApprovals.length}
          </span>
        )}

        <span
          title={`SSE: ${sseStatus}`}
          className="inline-flex items-center gap-1 text-[10px] text-slate-500"
        >
          <Radio
            className={`h-3 w-3 ${
              sseStatus === 'connected'
                ? 'text-emerald-500'
                : sseStatus === 'reconnecting'
                  ? 'text-amber-500'
                  : 'text-slate-400'
            }`}
          />
          <span className="hidden sm:inline">{sseStatus}</span>
        </span>

        {plugins.map((plugin) =>
          plugin.headerActions ? <div key={plugin.id}>{plugin.headerActions()}</div> : null
        )}

        <button
          type="button"
          aria-label="Toggle Inspector"
          onClick={() => setInspectorOpen(!inspectorOpen)}
          className="rounded p-1 text-slate-600 hover:bg-slate-100"
        >
          {inspectorOpen ? (
            <PanelRightClose className="h-4 w-4" />
          ) : (
            <PanelRightOpen className="h-4 w-4" />
          )}
        </button>
      </div>
    </header>
  );
}
