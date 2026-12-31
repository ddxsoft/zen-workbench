import { useState } from 'react';
import { Pencil, Plus, RefreshCw, ShieldCheck, Trash2 } from 'lucide-react';
import {
  WorkbenchApiError,
  type ProviderModelEntry,
  type ProviderProfileSummary,
  type ProviderProfileTestResult,
  type UpsertProviderProfileRequest,
} from '@zen-agent/workbench-sdk';
import { useWorkbenchStore } from '../../../store/workbenchStore.js';
import { CapabilityBadge } from '../components/CapabilityBadge.js';
import { ConfigSnippetCard } from '../components/ConfigSnippetCard.js';
import {
  formatProviderProfileSnippet,
  splitListInput,
  type ProviderProfileDraft,
  type SnippetFormat,
} from '../configGenerators.js';

function buildModelEntries(
  rawModels: string,
  defaultModel: string,
  existingModels: ProviderModelEntry[]
): ProviderModelEntry[] {
  const existingById = new Map(existingModels.map((m) => [m.model, m]));
  const ids = splitListInput(rawModels);
  const normalizedDefault = defaultModel.trim();
  if (normalizedDefault && !ids.includes(normalizedDefault)) {
    ids.unshift(normalizedDefault);
  }
  const uniqueIds = Array.from(new Set(ids));
  return uniqueIds.map((modelId) => {
    const existing = existingById.get(modelId);
    if (existing) {
      return {
        model: existing.model,
        display_name: existing.display_name || existing.model,
        ...(existing.max_context_units !== undefined && existing.max_context_units !== null
          ? { max_context_units: existing.max_context_units }
          : {}),
        supports_tools: existing.supports_tools,
        supports_streaming: existing.supports_streaming,
      };
    }
    return {
      model: modelId,
      display_name: modelId,
      supports_tools: true,
      supports_streaming: true,
    };
  });
}

const DEFAULT_DRAFT: ProviderProfileDraft = {
  profileName: 'custom',
  provider: 'openai_compatible',
  baseUrl: 'https://api.openai.com/v1',
  apiKeyEnv: 'OPENAI_API_KEY',
  defaultModel: 'gpt-4.1',
  models: 'gpt-4.1, gpt-4.1-mini',
};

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
  const [saving, setSaving] = useState(false);
  const [testingProfile, setTestingProfile] = useState<string | null>(null);
  const [deletingProfile, setDeletingProfile] = useState<string | null>(null);
  const [confirmDeleteName, setConfirmDeleteName] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<{
    profileName: string;
    result: ProviderProfileTestResult;
  } | null>(null);
  const [notice, setNotice] = useState<{ kind: 'info' | 'warning' | 'error'; text: string } | null>(
    null
  );
  const [snippetFormat, setSnippetFormat] = useState<SnippetFormat>('toml');

  const [draft, setDraft] = useState<ProviderProfileDraft>(DEFAULT_DRAFT);
  const [apiFormat, setApiFormat] = useState('');
  const [apiVersion, setApiVersion] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [clearSecret, setClearSecret] = useState(false);
  const [editingRevision, setEditingRevision] = useState<number | null>(null);
  const [editingHasSecret, setEditingHasSecret] = useState(false);
  const [editingModels, setEditingModels] = useState<ProviderModelEntry[]>([]);

  const activeProfileName = providerProfiles?.active_profile_name ?? null;
  const profiles = providerProfiles?.profiles ?? [];

  const handleNewProfile = () => {
    setDraft(DEFAULT_DRAFT);
    setApiFormat('');
    setApiVersion('');
    setApiKey('');
    setClearSecret(false);
    setEditingRevision(null);
    setEditingHasSecret(false);
    setEditingModels([]);
    setNotice(null);
  };

  const handleEditProfile = (profile: ProviderProfileSummary) => {
    const modelEntries =
      profile.models && profile.models.length > 0
        ? profile.models
        : profile.active_model
          ? [
              {
                model: profile.active_model,
                display_name: profile.active_model,
                supports_tools: true,
                supports_streaming: true,
              },
            ]
          : [];
    const defaultModel = profile.default_model || profile.active_model || modelEntries[0]?.model || '';
    setDraft({
      profileName: profile.profile_name,
      provider: profile.provider,
      baseUrl: profile.base_url_redacted ?? '',
      apiKeyEnv: profile.api_key_env ?? '',
      defaultModel,
      models: modelEntries.map((m) => m.model).join(', '),
    });
    setApiFormat(profile.api_format ?? '');
    setApiVersion(profile.api_version ?? '');
    setApiKey('');
    setClearSecret(false);
    setEditingRevision(typeof profile.revision === 'number' && profile.revision > 0 ? profile.revision : 1);
    setEditingHasSecret(Boolean(profile.has_secret));
    setEditingModels(modelEntries);
    setNotice({ kind: 'info', text: `Editing profile "${profile.profile_name}".` });
  };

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

  const handleSaveProfile = async () => {
    if (!client || !canWriteConfig) return;
    const profileName = draft.profileName.trim();
    const provider = draft.provider.trim();
    const defaultModel = draft.defaultModel.trim();
    if (!profileName || !provider || !defaultModel) {
      setNotice({
        kind: 'error',
        text: 'Profile name, provider type, and default model are required.',
      });
      return;
    }

    const models = buildModelEntries(draft.models, defaultModel, editingModels);
    if (models.length === 0) {
      setNotice({ kind: 'error', text: 'At least one model entry is required.' });
      return;
    }

    const trimmedSecret = apiKey.trim();
    const body: UpsertProviderProfileRequest = {
      ...(editingRevision !== null ? { expected_revision: editingRevision } : {}),
      provider,
      ...(apiFormat.trim() ? { api_format: apiFormat.trim() } : {}),
      base_url: draft.baseUrl.trim() ? draft.baseUrl.trim() : null,
      ...(apiVersion.trim() ? { api_version: apiVersion.trim() } : {}),
      api_key_env: draft.apiKeyEnv.trim() ? draft.apiKeyEnv.trim() : null,
      ...(trimmedSecret ? { api_key: trimmedSecret } : {}),
      ...(!trimmedSecret && clearSecret ? { clear_secret: true } : {}),
      default_model: defaultModel,
      models,
    };

    setSaving(true);
    setNotice(null);
    try {
      const res = await client.upsertProviderProfile(profileName, body);
      setApiKey('');
      setClearSecret(false);
      setEditingRevision(
        typeof res.profile.revision === 'number' && res.profile.revision > 0
          ? res.profile.revision
          : (editingRevision ?? 1)
      );
      setEditingHasSecret(Boolean(res.profile.has_secret));
      if (res.profile.models) {
        setEditingModels(res.profile.models);
      }
      await refreshCore();
      setNotice({
        kind: 'info',
        text: `Saved profile "${res.profile.profile_name}"${res.hot_reloaded ? ' (hot-reloaded)' : ''}.`,
      });
    } catch (err) {
      if (err instanceof WorkbenchApiError && err.status === 409) {
        await refreshCore();
        setNotice({
          kind: 'warning',
          text: 'Profile revision conflict (409). Refreshed latest profiles — review before saving again.',
        });
      } else {
        const msg = err instanceof Error ? err.message : 'Failed to save provider profile';
        setNotice({ kind: 'error', text: msg });
        reportError(err, msg);
      }
    } finally {
      setSaving(false);
    }
  };

  const handleTestProfile = async (profileName: string) => {
    if (!client || !canWriteConfig) return;
    setTestingProfile(profileName);
    setNotice(null);
    setTestResult(null);
    try {
      const res = await client.testProviderProfile(profileName);
      setTestResult({ profileName, result: res.result });
      await refreshCore();
    } catch (err) {
      const msg = err instanceof Error ? err.message : `Failed to test profile "${profileName}"`;
      setNotice({ kind: 'error', text: msg });
      reportError(err, msg);
    } finally {
      setTestingProfile(null);
    }
  };

  const handleDeleteProfile = async (profile: ProviderProfileSummary) => {
    if (!client || !canWriteConfig) return;
    const rev = typeof profile.revision === 'number' && profile.revision > 0 ? profile.revision : 1;
    setDeletingProfile(profile.profile_name);
    setNotice(null);
    try {
      const res = await client.deleteProviderProfile(profile.profile_name, rev);
      setConfirmDeleteName(null);
      if (editingRevision !== null && draft.profileName.trim() === profile.profile_name) {
        handleNewProfile();
      }
      await refreshCore();
      setNotice({
        kind: 'info',
        text: `Deleted profile "${res.deleted_profile_name}".`,
      });
    } catch (err) {
      if (err instanceof WorkbenchApiError && err.status === 409) {
        await refreshCore();
        setConfirmDeleteName(null);
        setNotice({
          kind: 'warning',
          text: `Cannot delete "${profile.profile_name}" (409 conflict: active profile or stale revision). Refreshed list.`,
        });
      } else {
        const msg =
          err instanceof Error ? err.message : `Failed to delete profile "${profile.profile_name}"`;
        setNotice({ kind: 'error', text: msg });
        reportError(err, msg);
      }
    } finally {
      setDeletingProfile(null);
    }
  };

  const snippet = formatProviderProfileSnippet(draft, snippetFormat);

  return (
    <div data-testid="settings-section-llm" className="space-y-5 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-slate-600 dark:text-slate-400">
          Switch active profiles/models live and manage provider profiles.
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
              : notice.kind === 'warning'
                ? 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-200'
                : 'border-sky-200 bg-sky-50 text-sky-900 dark:border-sky-800 dark:bg-sky-950/50 dark:text-sky-200'
          }`}
        >
          {notice.text}
        </div>
      )}

      {testResult && (
        <div
          data-testid="provider-test-result"
          className={`rounded-md border px-3 py-2 text-[11px] ${
            testResult.result.ok
              ? 'border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200'
              : 'border-rose-300 bg-rose-50 text-rose-900 dark:border-rose-800 dark:bg-rose-950/50 dark:text-rose-200'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2 font-medium">
            <span>
              Test {testResult.profileName}: {testResult.result.status} ({testResult.result.reason_code})
            </span>
            <span className="font-mono text-[10px]">{testResult.result.latency_ms}ms</span>
          </div>
          <p className="mt-0.5">{testResult.result.message}</p>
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
              disabled={!canControl || switching || profiles.length === 0}
              value={activeProfileName ?? ''}
              onChange={(e) => void handleProfileChange(e.target.value)}
              className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 disabled:opacity-50 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
            >
              {profiles.length === 0 && <option value="">No profiles exposed</option>}
              {profiles.map((p) => (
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

      {profiles.length > 0 && (
        <section className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-semibold text-slate-800 dark:text-slate-100">
              Saved Profiles ({profiles.length})
            </h3>
            {canWriteConfig && (
              <button
                type="button"
                onClick={handleNewProfile}
                className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2 py-0.5 text-[10px] font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
              >
                <Plus className="h-3 w-3" />
                <span>New Profile</span>
              </button>
            )}
          </div>
          <div className="space-y-1.5">
            {profiles.map((profile) => {
              const isActive = profile.profile_name === activeProfileName;
              const isTesting = testingProfile === profile.profile_name;
              const isDeleting = deletingProfile === profile.profile_name;
              const secretBadge = profile.has_secret
                ? `secret: ${profile.secret_hint || 'stored'}`
                : profile.api_key_env
                  ? `env: ${profile.api_key_env}`
                  : 'no secret';
              return (
                <div
                  key={profile.profile_name}
                  data-testid={`provider-profile-row-${profile.profile_name}`}
                  className="rounded-lg border border-slate-200 bg-white p-2.5 dark:border-slate-700 dark:bg-slate-900"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-mono text-[11px] font-semibold text-slate-900 dark:text-slate-100">
                          {profile.profile_name}
                        </span>
                        {isActive && (
                          <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-medium text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300">
                            active
                          </span>
                        )}
                        <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                          {profile.provider}
                        </span>
                        {typeof profile.revision === 'number' && profile.revision > 0 && (
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                            rev {profile.revision}
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-2 font-mono text-[10px] text-slate-500 dark:text-slate-400">
                        <span>model: {profile.active_model}</span>
                        <span>{secretBadge}</span>
                        {profile.latest_check_status && (
                          <span>check: {profile.latest_check_status}</span>
                        )}
                      </div>
                    </div>

                    {canWriteConfig && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          aria-label={`Edit profile ${profile.profile_name}`}
                          onClick={() => handleEditProfile(profile)}
                          className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2 py-0.5 text-[10px] text-slate-700 hover:bg-slate-100 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                        >
                          <Pencil className="h-3 w-3" />
                          <span>Edit</span>
                        </button>
                        <button
                          type="button"
                          aria-label={`Test profile ${profile.profile_name}`}
                          disabled={isTesting}
                          onClick={() => void handleTestProfile(profile.profile_name)}
                          className="inline-flex items-center gap-1 rounded border border-sky-300 bg-sky-50 px-2 py-0.5 text-[10px] font-medium text-sky-900 hover:bg-sky-100 disabled:opacity-50 dark:border-sky-800 dark:bg-sky-950/60 dark:text-sky-200"
                        >
                          <ShieldCheck className="h-3 w-3" />
                          <span>{isTesting ? 'Testing...' : 'Test'}</span>
                        </button>
                        {confirmDeleteName !== profile.profile_name ? (
                          <button
                            type="button"
                            aria-label={`Delete profile ${profile.profile_name}`}
                            disabled={isActive || isDeleting}
                            title={isActive ? 'Cannot delete the active profile' : 'Delete profile'}
                            onClick={() => setConfirmDeleteName(profile.profile_name)}
                            className="inline-flex items-center gap-1 rounded border border-rose-300 bg-white px-2 py-0.5 text-[10px] text-rose-700 hover:bg-rose-50 disabled:cursor-not-allowed disabled:opacity-40 dark:border-rose-800 dark:bg-slate-900 dark:text-rose-300"
                          >
                            <Trash2 className="h-3 w-3" />
                            <span>Delete</span>
                          </button>
                        ) : (
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              disabled={isDeleting}
                              onClick={() => void handleDeleteProfile(profile)}
                              className="rounded bg-rose-600 px-2 py-0.5 text-[10px] font-medium text-white hover:bg-rose-700 disabled:opacity-50"
                            >
                              {isDeleting ? 'Deleting...' : 'Confirm'}
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteName(null)}
                              className="rounded border border-slate-300 px-1.5 py-0.5 text-[10px] text-slate-600 dark:border-slate-600 dark:text-slate-300"
                            >
                              Cancel
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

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
              {editingRevision !== null
                ? `Edit Profile (rev ${editingRevision})`
                : 'Provider Profile Builder'}
            </h3>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Raw API keys are write-only and never stored in browser storage or exported snippets.
            </p>
          </div>
          <button
            type="button"
            disabled={!canWriteConfig || saving}
            onClick={() => void handleSaveProfile()}
            title={
              canWriteConfig
                ? 'Save profile to engine'
                : 'Requires engine capability flag: provider_config_write'
            }
            className="rounded-md bg-slate-900 px-3 py-1 text-[11px] font-medium text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-white"
          >
            {saving ? 'Saving...' : 'Save Profile'}
          </button>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="space-y-1">
            <span className="block text-[11px] font-medium text-slate-700 dark:text-slate-300">
              Profile Name
            </span>
            <input
              type="text"
              aria-label="Profile Name"
              disabled={editingRevision !== null && canWriteConfig}
              value={draft.profileName}
              onChange={(e) => setDraft({ ...draft, profileName: e.target.value })}
              className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 disabled:opacity-60 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
            />
          </label>
          <label className="space-y-1">
            <span className="block text-[11px] font-medium text-slate-700 dark:text-slate-300">
              Provider Type
            </span>
            <select
              aria-label="Provider Type"
              value={draft.provider}
              onChange={(e) => setDraft({ ...draft, provider: e.target.value })}
              className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
            >
              <option value="openai_compatible">openai_compatible</option>
              <option value="openai">openai</option>
              <option value="anthropic">anthropic</option>
              <option value="gemini">gemini</option>
              <option value="ollama">ollama</option>
              <option value="custom">custom</option>
            </select>
          </label>
          <label className="space-y-1">
            <span className="block text-[11px] font-medium text-slate-700 dark:text-slate-300">
              API Format (optional)
            </span>
            <input
              type="text"
              aria-label="API Format"
              value={apiFormat}
              onChange={(e) => setApiFormat(e.target.value)}
              placeholder="openai_chat"
              className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
            />
          </label>
          <label className="space-y-1">
            <span className="block text-[11px] font-medium text-slate-700 dark:text-slate-300">
              API Version (optional)
            </span>
            <input
              type="text"
              aria-label="API Version"
              value={apiVersion}
              onChange={(e) => setApiVersion(e.target.value)}
              placeholder="2024-10-21"
              className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
            />
          </label>
          <label className="space-y-1 sm:col-span-2">
            <span className="block text-[11px] font-medium text-slate-700 dark:text-slate-300">
              Base URL
            </span>
            <input
              type="text"
              aria-label="Base URL"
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
              aria-label="API Key Env Var"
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
              aria-label="Default Model"
              value={draft.defaultModel}
              onChange={(e) => setDraft({ ...draft, defaultModel: e.target.value })}
              className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
            />
          </label>
          {canWriteConfig && (
            <div className="space-y-2 sm:col-span-2">
              <label className="space-y-1">
                <span className="block text-[11px] font-medium text-slate-700 dark:text-slate-300">
                  API Key (write-only, optional)
                </span>
                <input
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  aria-label="Provider API Key"
                  value={apiKey}
                  onChange={(e) => {
                    const next = e.target.value;
                    setApiKey(next);
                    if (next.trim()) setClearSecret(false);
                  }}
                  placeholder={editingHasSecret ? 'Leave blank to keep stored secret' : 'Optional write-only secret'}
                  className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
                />
              </label>
              {editingHasSecret && (
                <label className="flex items-center gap-2 text-[11px] text-slate-700 dark:text-slate-300">
                  <input
                    type="checkbox"
                    disabled={Boolean(apiKey.trim())}
                    checked={clearSecret}
                    onChange={(e) => setClearSecret(e.target.checked)}
                    className="h-3.5 w-3.5 accent-slate-900 dark:accent-slate-200"
                  />
                  <span>Clear stored secret</span>
                </label>
              )}
            </div>
          )}
          <label className="space-y-1 sm:col-span-2">
            <span className="block text-[11px] font-medium text-slate-700 dark:text-slate-300">
              Models (comma or newline separated)
            </span>
            <input
              type="text"
              aria-label="Models"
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
          helperText="Generated snippets always use api_key_env and never include raw API keys."
        />
      </section>
    </div>
  );
}
