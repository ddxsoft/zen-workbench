import { useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { useWorkbenchStore } from '../../../store/workbenchStore.js';
import { CapabilityBadge } from '../components/CapabilityBadge.js';
import { ConfigSnippetCard } from '../components/ConfigSnippetCard.js';
import {
  formatProviderProfileSnippet,
  type ProviderProfileDraft,
  type SnippetFormat,
} from '../configGenerators.js';

export function LlmSettingsSection() {
  const client = useWorkbenchStore((s) => s.client);
  const capabilities = useWorkbenchStore((s) => s.capabilities);
  const providerStatus = useWorkbenchStore((s) => s.providerStatus);
  const providerModels = useWorkbenchStore((s) => s.providerModels);
  const providerProfiles = useWorkbenchStore((s) => s.providerProfiles);
  const refreshCore = useWorkbenchStore((s) => s.refreshCore);
  const reportError = useWorkbenchStore((s) => s.reportError);

  const canControl = Boolean(capabilities?.features.provider_control);
  const canWriteConfig = Boolean(capabilities?.features.provider_config_write);

  const [switching, setSwitching] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'info' | 'error'; text: string } | null>(null);
  const [snippetFormat, setSnippetFormat] = useState<SnippetFormat>('toml');
  const [draft, setDraft] = useState<ProviderProfileDraft>({
    profileName: 'custom',
    provider: 'openai_compatible',
    baseUrl: 'https://api.openai.com/v1',
    apiKeyEnv: 'OPENAI_API_KEY',
    defaultModel: 'gpt-4.1',
    models: 'gpt-4.1, gpt-4.1-mini',
  });

  const handleProfileChange = async (profileName: string) => {
    if (!client || !profileName) return;
    setSwitching(true);
    setNotice(null);
    try {
      await client.switchProviderProfile({ profile_name: profileName });
      await refreshCore();
      setNotice({ kind: 'info', text: `Switched active profile to "${profileName}".` });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to switch provider profile';
      setNotice({ kind: 'error', text: msg });
      reportError(err, msg);
    } finally {
      setSwitching(false);
    }
  };

  const handleModelChange = async (model: string) => {
    if (!client || !model) return;
    setSwitching(true);
    setNotice(null);
    try {
      await client.switchProviderModel({ model });
      await refreshCore();
      setNotice({ kind: 'info', text: `Switched active model to "${model}".` });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to switch model';
      setNotice({ kind: 'error', text: msg });
      reportError(err, msg);
    } finally {
      setSwitching(false);
    }
  };

  const snippet = formatProviderProfileSnippet(draft, snippetFormat);

  return (
    <div data-testid="settings-section-llm" className="space-y-5 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-slate-600 dark:text-slate-400">
          Switch active profiles/models live and draft new provider profile configs.
        </p>
        <div className="flex items-center gap-1.5">
          <CapabilityBadge enabled={canControl} flagName="provider_control" liveLabel="Switch Live" />
          <CapabilityBadge enabled={canWriteConfig} flagName="provider_config_write" />
        </div>
      </div>

      {notice && (
        <div
          role={notice.kind === 'error' ? 'alert' : 'status'}
          className={`rounded-md border px-3 py-1.5 text-[11px] ${
            notice.kind === 'error'
              ? 'border-rose-300 bg-rose-50 text-rose-800 dark:border-rose-800 dark:bg-rose-950/50 dark:text-rose-200'
              : 'border-sky-200 bg-sky-50 text-sky-900 dark:border-sky-800 dark:bg-sky-950/50 dark:text-sky-200'
          }`}
        >
          {notice.text}
        </div>
      )}

      <section className="space-y-3 rounded-lg border border-slate-200 bg-slate-50 p-3 dark:border-slate-700 dark:bg-slate-900/70">
        <div className="flex items-center justify-between">
          <h3 className="font-semibold text-slate-800 dark:text-slate-100">Active Runtime</h3>
          <button
            type="button"
            disabled={switching}
            onClick={() => void refreshCore()}
            className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2 py-0.5 text-[10px] text-slate-700 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
          >
            <RefreshCw className="h-3 w-3" />
            <span>Refresh</span>
          </button>
        </div>

        <div className="grid grid-cols-2 gap-2 text-[11px] sm:grid-cols-4">
          <div className="rounded border border-slate-200 bg-white p-2 dark:border-slate-700 dark:bg-slate-900">
            <div className="text-[10px] text-slate-500 dark:text-slate-400">Provider</div>
            <div className="truncate font-mono font-semibold text-slate-900 dark:text-slate-100">
              {providerStatus?.provider ?? 'n/a'}
            </div>
          </div>
          <div className="rounded border border-slate-200 bg-white p-2 dark:border-slate-700 dark:bg-slate-900">
            <div className="text-[10px] text-slate-500 dark:text-slate-400">Active Profile</div>
            <div className="truncate font-mono font-semibold text-slate-900 dark:text-slate-100">
              {providerStatus?.active_profile_name ?? 'default'}
            </div>
          </div>
          <div className="rounded border border-slate-200 bg-white p-2 dark:border-slate-700 dark:bg-slate-900">
            <div className="text-[10px] text-slate-500 dark:text-slate-400">Active Model</div>
            <div className="truncate font-mono font-semibold text-slate-900 dark:text-slate-100">
              {providerStatus?.active_model ?? 'n/a'}
            </div>
          </div>
          <div className="rounded border border-slate-200 bg-white p-2 dark:border-slate-700 dark:bg-slate-900">
            <div className="text-[10px] text-slate-500 dark:text-slate-400">Check Status</div>
            <div className="truncate font-mono font-semibold text-slate-900 dark:text-slate-100">
              {providerStatus?.latest_check_status ?? 'unknown'}
            </div>
          </div>
        </div>

        {providerStatus?.base_url_redacted && (
          <p className="font-mono text-[10px] text-slate-500 dark:text-slate-400">
            Endpoint: {providerStatus.base_url_redacted}
          </p>
        )}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="space-y-1">
            <span className="block text-[11px] font-medium text-slate-700 dark:text-slate-300">
              Switch Profile
            </span>
            <select
              aria-label="Settings Provider Profile"
              disabled={!canControl || switching || !providerProfiles?.profiles.length}
              value={providerProfiles?.active_profile_name ?? ''}
              onChange={(e) => void handleProfileChange(e.target.value)}
              className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 disabled:opacity-50 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
            >
              {(providerProfiles?.profiles ?? []).length === 0 && (
                <option value="">No profiles exposed</option>
              )}
              {(providerProfiles?.profiles ?? []).map((p) => (
                <option key={p.profile_name} value={p.profile_name}>
                  {p.profile_name} ({p.provider})
                </option>
              ))}
            </select>
          </label>

          <label className="space-y-1">
            <span className="block text-[11px] font-medium text-slate-700 dark:text-slate-300">
              Switch Model
            </span>
            <select
              aria-label="Settings Active Model"
              disabled={!canControl || switching || !providerModels?.models.length}
              value={providerStatus?.active_model ?? providerModels?.active_model ?? ''}
              onChange={(e) => void handleModelChange(e.target.value)}
              className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 disabled:opacity-50 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
            >
              {(providerModels?.models ?? []).length === 0 && (
                <option value="">No models exposed</option>
              )}
              {(providerModels?.models ?? []).map((m) => (
                <option key={m.model} value={m.model}>
                  {m.display_name || m.model}
                </option>
              ))}
            </select>
          </label>
        </div>
      </section>

      {providerModels && providerModels.models.length > 0 && (
        <section className="space-y-2">
          <h3 className="font-semibold text-slate-800 dark:text-slate-100">
            Configured Models ({providerModels.models.length})
          </h3>
          <div className="divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white dark:divide-slate-700 dark:border-slate-700 dark:bg-slate-900">
            {providerModels.models.map((m) => (
              <div key={m.model} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                <div className="min-w-0">
                  <div className="font-mono text-[11px] font-medium text-slate-900 dark:text-slate-100">
                    {m.display_name || m.model}
                  </div>
                  <div className="font-mono text-[10px] text-slate-500 dark:text-slate-400">
                    {m.model}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1 text-[10px]">
                  {m.max_context_units && (
                    <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                      {m.max_context_units.toLocaleString()} ctx
                    </span>
                  )}
                  {m.supports_tools && (
                    <span className="rounded bg-indigo-100 px-1.5 py-0.5 text-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-300">
                      tools
                    </span>
                  )}
                  {m.supports_streaming && (
                    <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300">
                      streaming
                    </span>
                  )}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      <section className="space-y-3 border-t border-slate-200 pt-4 dark:border-slate-700">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="font-semibold text-slate-800 dark:text-slate-100">
              Provider Profile Builder
            </h3>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Use environment variable names for API keys; raw secrets are never stored in browser
              storage or exported snippets.
            </p>
          </div>
          <button
            type="button"
            disabled={!canWriteConfig}
            title={
              canWriteConfig
                ? 'Save profile to engine'
                : 'Requires engine capability flag: provider_config_write'
            }
            className="rounded-md bg-slate-900 px-3 py-1 text-[11px] font-medium text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-white"
          >
            Save Profile
          </button>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="space-y-1">
            <span className="block text-[11px] font-medium text-slate-700 dark:text-slate-300">
              Profile Name
            </span>
            <input
              type="text"
              value={draft.profileName}
              onChange={(e) => setDraft({ ...draft, profileName: e.target.value })}
              className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
            />
          </label>
          <label className="space-y-1">
            <span className="block text-[11px] font-medium text-slate-700 dark:text-slate-300">
              Provider Type
            </span>
            <select
              value={draft.provider}
              onChange={(e) => setDraft({ ...draft, provider: e.target.value })}
              className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
            >
              <option value="openai_compatible">openai_compatible</option>
              <option value="anthropic">anthropic</option>
              <option value="gemini">gemini</option>
              <option value="ollama">ollama</option>
              <option value="custom">custom</option>
            </select>
          </label>
          <label className="space-y-1 sm:col-span-2">
            <span className="block text-[11px] font-medium text-slate-700 dark:text-slate-300">
              Base URL
            </span>
            <input
              type="text"
              value={draft.baseUrl}
              onChange={(e) => setDraft({ ...draft, baseUrl: e.target.value })}
              className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
            />
          </label>
          <label className="space-y-1">
            <span className="block text-[11px] font-medium text-slate-700 dark:text-slate-300">
              API Key Env Var
            </span>
            <input
              type="text"
              value={draft.apiKeyEnv}
              onChange={(e) => setDraft({ ...draft, apiKeyEnv: e.target.value })}
              placeholder="OPENAI_API_KEY"
              className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
            />
          </label>
          <label className="space-y-1">
            <span className="block text-[11px] font-medium text-slate-700 dark:text-slate-300">
              Default Model
            </span>
            <input
              type="text"
              value={draft.defaultModel}
              onChange={(e) => setDraft({ ...draft, defaultModel: e.target.value })}
              className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
            />
          </label>
          <label className="space-y-1 sm:col-span-2">
            <span className="block text-[11px] font-medium text-slate-700 dark:text-slate-300">
              Models (comma or newline separated)
            </span>
            <input
              type="text"
              value={draft.models}
              onChange={(e) => setDraft({ ...draft, models: e.target.value })}
              className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
            />
          </label>
        </div>

        <ConfigSnippetCard
          title="Generated Profile Snippet"
          filenameHint={`provider-profile.${snippetFormat}`}
          format={snippetFormat}
          onFormatChange={setSnippetFormat}
          content={snippet}
          helperText="Direct engine editing activates automatically once zen-personal enables provider_config_write."
        />
      </section>
    </div>
  );
}
