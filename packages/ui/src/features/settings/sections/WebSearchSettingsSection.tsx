import { useCallback, useEffect, useState } from 'react';
import {
  WorkbenchApiError,
  type UpdateWebSearchConfigRequest,
  type WebSearchConfigResponse,
  type WebSearchTestResult,
} from '@zen-agent/workbench-sdk';
import { useWorkbenchStore } from '../../../store/workbenchStore.js';
import { CapabilityBadge } from '../components/CapabilityBadge.js';
import { ConfigSnippetCard } from '../components/ConfigSnippetCard.js';
import {
  formatWebSearchSnippet,
  splitListInput,
  type SnippetFormat,
  type WebSearchConfigDraft,
} from '../configGenerators.js';

const DEFAULT_ENDPOINTS: Record<WebSearchConfigDraft['provider'], string> = {
  tavily: 'https://api.tavily.com',
  brave: 'https://api.search.brave.com/res/v1/web/search',
  serper: 'https://google.serper.dev/search',
  searxng: 'http://127.0.0.1:8088',
  custom: '',
};

export function WebSearchSettingsSection() {
  const client = useWorkbenchStore((s) => s.client);
  const capabilities = useWorkbenchStore((s) => s.capabilities);
  const reportError = useWorkbenchStore((s) => s.reportError);

  const canWrite = Boolean(capabilities?.features.web_search_config);

  const [format, setFormat] = useState<SnippetFormat>('toml');
  const [revision, setRevision] = useState(0);
  const [hasSecret, setHasSecret] = useState(false);
  const [secretHint, setSecretHint] = useState<string | null>(null);
  const [apiKey, setApiKey] = useState('');
  const [clearSecret, setClearSecret] = useState(false);
  const [loadingConfig, setLoadingConfig] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<WebSearchTestResult | null>(null);
  const [notice, setNotice] = useState<{ kind: 'info' | 'warning' | 'error'; text: string } | null>(
    null
  );

  const [draft, setDraft] = useState<WebSearchConfigDraft>({
    enabled: false,
    provider: 'tavily',
    endpoint: DEFAULT_ENDPOINTS.tavily,
    apiKeyEnv: 'TAVILY_API_KEY',
    maxResults: 5,
    safeSearch: 'moderate',
    allowedDomains: '',
    blockedDomains: '',
  });

  const applyConfigResponse = useCallback((res: WebSearchConfigResponse) => {
    setRevision(res.revision);
    setHasSecret(Boolean(res.config.has_secret));
    setSecretHint(res.config.secret_hint ?? null);
    setDraft({
      enabled: res.config.enabled,
      provider:
        res.config.provider === 'tavily' ||
        res.config.provider === 'brave' ||
        res.config.provider === 'serper' ||
        res.config.provider === 'searxng' ||
        res.config.provider === 'custom'
          ? res.config.provider
          : 'tavily',
      endpoint: res.config.endpoint,
      apiKeyEnv: res.config.api_key_env ?? '',
      maxResults: res.config.max_results,
      safeSearch: res.config.safe_search,
      allowedDomains: res.config.allowed_domains.join(', '),
      blockedDomains: res.config.blocked_domains.join(', '),
    });
  }, []);

  const loadConfig = useCallback(async () => {
    if (!client || !canWrite) return;
    setLoadingConfig(true);
    try {
      const res = await client.getWebSearchConfig();
      applyConfigResponse(res);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to load web search config';
      setNotice({ kind: 'error', text: msg });
      reportError(err, msg);
    } finally {
      setLoadingConfig(false);
    }
  }, [client, canWrite, applyConfigResponse, reportError]);

  useEffect(() => {
    void loadConfig();
  }, [loadConfig]);

  const handleSave = async () => {
    if (!client || !canWrite) return;
    const trimmedSecret = apiKey.trim();
    const maxResults = Math.max(1, Math.min(20, Math.round(draft.maxResults) || 5));
    const body: UpdateWebSearchConfigRequest = {
      expected_revision: revision,
      enabled: draft.enabled,
      provider: 'tavily',
      endpoint: draft.endpoint.trim(),
      api_key_env: draft.apiKeyEnv.trim() ? draft.apiKeyEnv.trim() : null,
      ...(trimmedSecret ? { api_key: trimmedSecret } : {}),
      ...(!trimmedSecret && clearSecret ? { clear_secret: true } : {}),
      max_results: maxResults,
      safe_search: draft.safeSearch,
      allowed_domains: splitListInput(draft.allowedDomains),
      blocked_domains: splitListInput(draft.blockedDomains),
    };

    setSaving(true);
    setNotice(null);
    try {
      const res = await client.updateWebSearchConfig(body);
      applyConfigResponse(res);
      setApiKey('');
      setClearSecret(false);
      setNotice({
        kind: 'info',
        text: `Saved web search config (rev ${res.revision})${res.hot_reloaded ? ' · hot-reloaded' : ''}.`,
      });
    } catch (err) {
      if (err instanceof WorkbenchApiError && err.status === 409) {
        await loadConfig();
        setNotice({
          kind: 'warning',
          text: 'Web search config revision conflict (409). Reloaded latest settings — please review and save again.',
        });
      } else {
        const msg = err instanceof Error ? err.message : 'Failed to save web search config';
        setNotice({ kind: 'error', text: msg });
        reportError(err, msg);
      }
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async () => {
    if (!client || !canWrite) return;
    const trimmedSecret = apiKey.trim();
    setTesting(true);
    setNotice(null);
    setTestResult(null);
    try {
      const res = await client.testWebSearchConfig({
        provider: 'tavily',
        ...(draft.endpoint.trim() ? { endpoint: draft.endpoint.trim() } : {}),
        ...(draft.apiKeyEnv.trim() ? { api_key_env: draft.apiKeyEnv.trim() } : {}),
        ...(trimmedSecret ? { api_key: trimmedSecret } : {}),
      });
      setTestResult(res.result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to test web search connectivity';
      setNotice({ kind: 'error', text: msg });
      reportError(err, msg);
    } finally {
      setTesting(false);
    }
  };

  const snippet = formatWebSearchSnippet(draft, format);

  return (
    <div data-testid="settings-section-web-search" className="space-y-4 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-slate-600 dark:text-slate-400">
          Configure external web search provider, result limits, and domain rules.
        </p>
        <div className="flex items-center gap-1.5">
          {canWrite && (
            <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-600 dark:bg-slate-800 dark:text-slate-300">
              rev {revision}
            </span>
          )}
          <CapabilityBadge enabled={canWrite} flagName="web_search_config" />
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
          data-testid="web-search-test-result"
          className={`rounded-md border px-3 py-2 text-[11px] ${
            testResult.ok
              ? 'border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200'
              : 'border-rose-300 bg-rose-50 text-rose-900 dark:border-rose-800 dark:bg-rose-950/50 dark:text-rose-200'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2 font-medium">
            <span>
              Probe ({testResult.provider}): {testResult.status} ({testResult.reason_code})
            </span>
            <span className="font-mono text-[10px]">{testResult.latency_ms}ms</span>
          </div>
          <p className="mt-0.5">{testResult.message}</p>
        </div>
      )}

      <div className="flex items-center justify-between rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 dark:border-slate-700 dark:bg-slate-900/70">
        <div>
          <div className="font-semibold text-slate-800 dark:text-slate-100">Enable Web Search</div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400">
            {loadingConfig
              ? 'Loading current web search configuration...'
              : 'Allow agents to query configured external search engines'}
          </div>
        </div>
        <input
          type="checkbox"
          aria-label="Enable Web Search"
          checked={draft.enabled}
          onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })}
          className="h-4 w-4 accent-slate-900 dark:accent-slate-200"
        />
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="space-y-1">
          <span className="block text-[11px] font-medium text-slate-700 dark:text-slate-300">
            Search Provider
          </span>
          <select
            aria-label="Search Provider"
            value={draft.provider}
            onChange={(e) => {
              const provider = e.target.value as WebSearchConfigDraft['provider'];
              setDraft({ ...draft, provider, endpoint: DEFAULT_ENDPOINTS[provider] });
            }}
            className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
          >
            <option value="tavily">Tavily</option>
            <option value="brave" disabled={canWrite}>
              {canWrite ? 'Brave Search (snippet only)' : 'Brave Search'}
            </option>
            <option value="serper" disabled={canWrite}>
              {canWrite ? 'Serper (snippet only)' : 'Serper (Google)'}
            </option>
            <option value="searxng" disabled={canWrite}>
              {canWrite ? 'SearXNG (snippet only)' : 'SearXNG (Self-hosted)'}
            </option>
            <option value="custom" disabled={canWrite}>
              {canWrite ? 'Custom HTTP (snippet only)' : 'Custom HTTP'}
            </option>
          </select>
        </label>

        <label className="space-y-1">
          <span className="block text-[11px] font-medium text-slate-700 dark:text-slate-300">
            API Key Env Var
          </span>
          <input
            type="text"
            aria-label="Web Search API Key Env Var"
            value={draft.apiKeyEnv}
            onChange={(e) => setDraft({ ...draft, apiKeyEnv: e.target.value })}
            placeholder="TAVILY_API_KEY"
            className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
          />
        </label>

        {canWrite && (
          <div className="space-y-1.5 sm:col-span-2">
            <label className="space-y-1">
              <span className="block text-[11px] font-medium text-slate-700 dark:text-slate-300">
                API Key (write-only, optional)
                {hasSecret && (
                  <span className="ml-1.5 font-mono text-[10px] text-emerald-700 dark:text-emerald-400">
                    stored{secretHint ? `: ${secretHint}` : ''}
                  </span>
                )}
              </span>
              <input
                type="password"
                autoComplete="off"
                spellCheck={false}
                aria-label="Web Search API Key"
                value={apiKey}
                onChange={(e) => {
                  const next = e.target.value;
                  setApiKey(next);
                  if (next.trim()) setClearSecret(false);
                }}
                placeholder={hasSecret ? 'Leave blank to keep stored secret' : 'Optional write-only API key'}
                className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
              />
            </label>
            {hasSecret && (
              <label className="flex items-center gap-1.5 text-[10px] text-slate-600 dark:text-slate-300">
                <input
                  type="checkbox"
                  disabled={Boolean(apiKey.trim())}
                  checked={clearSecret}
                  onChange={(e) => setClearSecret(e.target.checked)}
                  className="h-3 w-3 accent-slate-900 dark:accent-slate-200"
                />
                <span>Clear stored secret</span>
              </label>
            )}
          </div>
        )}

        <label className="space-y-1 sm:col-span-2">
          <span className="block text-[11px] font-medium text-slate-700 dark:text-slate-300">
            Endpoint URL
          </span>
          <input
            type="text"
            aria-label="Web Search Endpoint URL"
            value={draft.endpoint}
            onChange={(e) => setDraft({ ...draft, endpoint: e.target.value })}
            className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
          />
        </label>

        <label className="space-y-1">
          <span className="block text-[11px] font-medium text-slate-700 dark:text-slate-300">
            Max Results (1–20)
          </span>
          <input
            type="number"
            min={1}
            max={20}
            value={draft.maxResults}
            onChange={(e) => setDraft({ ...draft, maxResults: Number(e.target.value) })}
            className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
          />
        </label>

        <label className="space-y-1">
          <span className="block text-[11px] font-medium text-slate-700 dark:text-slate-300">
            Safe Search
          </span>
          <select
            value={draft.safeSearch}
            onChange={(e) =>
              setDraft({ ...draft, safeSearch: e.target.value as WebSearchConfigDraft['safeSearch'] })
            }
            className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
          >
            <option value="off">Off</option>
            <option value="moderate">Moderate</option>
            <option value="strict">Strict</option>
          </select>
        </label>

        <label className="space-y-1">
          <span className="block text-[11px] font-medium text-slate-700 dark:text-slate-300">
            Allowed Domains (optional)
          </span>
          <input
            type="text"
            aria-label="Allowed Domains"
            value={draft.allowedDomains}
            onChange={(e) => setDraft({ ...draft, allowedDomains: e.target.value })}
            placeholder="docs.rs, github.com"
            className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
          />
        </label>

        <label className="space-y-1">
          <span className="block text-[11px] font-medium text-slate-700 dark:text-slate-300">
            Blocked Domains (optional)
          </span>
          <input
            type="text"
            aria-label="Blocked Domains"
            value={draft.blockedDomains}
            onChange={(e) => setDraft({ ...draft, blockedDomains: e.target.value })}
            placeholder="example.com"
            className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
          />
        </label>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={!canWrite || saving}
          onClick={() => void handleSave()}
          title={canWrite ? 'Save web search config' : 'Requires engine flag: web_search_config'}
          className="rounded-md bg-slate-900 px-3 py-1.5 text-[11px] font-medium text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-white"
        >
          {saving ? 'Saving...' : 'Save Web Search Config'}
        </button>
        <button
          type="button"
          disabled={!canWrite || testing}
          onClick={() => void handleTest()}
          title={canWrite ? 'Test connectivity' : 'Requires engine flag: web_search_config'}
          className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
        >
          {testing ? 'Testing...' : 'Test Connectivity'}
        </button>
      </div>

      <ConfigSnippetCard
        title="Generated Web Search Snippet"
        filenameHint={`web-search.${format}`}
        format={format}
        onFormatChange={setFormat}
        content={snippet}
        helperText="API keys are write-only and never included in generated snippets. Currently live engine supports Tavily."
      />
    </div>
  );
}
