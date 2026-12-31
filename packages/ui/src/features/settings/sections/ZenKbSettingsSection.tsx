import { useCallback, useEffect, useState } from 'react';
import { ArrowUpRight, Brain, Database, RefreshCw } from 'lucide-react';
import {
  WorkbenchApiError,
  type UpdateZenKbConfigRequest,
  type ZenKbCollectionItem,
  type ZenKbConfigResponse,
  type ZenKbTestResult,
} from '@zen-agent/workbench-sdk';
import { useWorkbenchStore } from '../../../store/workbenchStore.js';
import { CapabilityBadge } from '../components/CapabilityBadge.js';
import { ConfigSnippetCard } from '../components/ConfigSnippetCard.js';
import {
  formatZenKbSnippet,
  splitListInput,
  type SnippetFormat,
  type ZenKbConfigDraft,
} from '../configGenerators.js';

export interface ZenKbSettingsSectionProps {
  onClose: () => void;
}

export function ZenKbSettingsSection({ onClose }: ZenKbSettingsSectionProps) {
  const client = useWorkbenchStore((s) => s.client);
  const capabilities = useWorkbenchStore((s) => s.capabilities);
  const setActiveInspectorTab = useWorkbenchStore((s) => s.setActiveInspectorTab);
  const reportError = useWorkbenchStore((s) => s.reportError);

  const canWrite = Boolean(capabilities?.features.zenkb_config);
  const memoriesEnabled = Boolean(capabilities?.features.memories);

  const [format, setFormat] = useState<SnippetFormat>('toml');
  const [memoryCount, setMemoryCount] = useState<number | null>(null);
  const [revision, setRevision] = useState(0);
  const [hasSecret, setHasSecret] = useState(false);
  const [secretHint, setSecretHint] = useState<string | null>(null);
  const [expectedInstanceId, setExpectedInstanceId] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [clearSecret, setClearSecret] = useState(false);
  const [loadingConfig, setLoadingConfig] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [loadingCollections, setLoadingCollections] = useState(false);
  const [collections, setCollections] = useState<ZenKbCollectionItem[] | null>(null);
  const [collectionsInstanceId, setCollectionsInstanceId] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<ZenKbTestResult | null>(null);
  const [notice, setNotice] = useState<{ kind: 'info' | 'warning' | 'error'; text: string } | null>(
    null
  );

  const [draft, setDraft] = useState<ZenKbConfigDraft>({
    enabled: false,
    baseUrl: 'http://127.0.0.1:8080',
    authMode: 'bearer_env',
    apiKeyEnv: 'ZENKB_API_KEY',
    defaultKbIds: '',
    mode: 'hybrid',
    topK: 8,
    scoreThreshold: 0.35,
    timeoutMs: 10000,
    includeCitations: true,
  });

  const applyConfigResponse = useCallback((res: ZenKbConfigResponse) => {
    setRevision(res.revision);
    setHasSecret(Boolean(res.config.has_secret));
    setSecretHint(res.config.secret_hint ?? null);
    setExpectedInstanceId(res.config.expected_instance_id ?? '');
    setDraft({
      enabled: res.config.enabled,
      baseUrl: res.config.base_url,
      authMode: res.config.auth_mode,
      apiKeyEnv: res.config.api_key_env ?? '',
      defaultKbIds: res.config.default_kb_ids.join(', '),
      mode: res.config.retrieval.mode,
      topK: res.config.retrieval.top_k,
      scoreThreshold: res.config.retrieval.score_threshold,
      timeoutMs: res.config.retrieval.timeout_ms,
      includeCitations: res.config.retrieval.include_citations,
    });
  }, []);

  const loadConfig = useCallback(async () => {
    if (!client || !canWrite) return;
    setLoadingConfig(true);
    try {
      const res = await client.getZenKbConfig();
      applyConfigResponse(res);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to load ZenKB config';
      setNotice({ kind: 'error', text: msg });
      reportError(err, msg);
    } finally {
      setLoadingConfig(false);
    }
  }, [client, canWrite, applyConfigResponse, reportError]);

  useEffect(() => {
    void loadConfig();
  }, [loadConfig]);

  useEffect(() => {
    if (!client || !memoriesEnabled) return;
    let cancelled = false;
    void client
      .listMemories({ limit: 50 })
      .then((res) => {
        if (!cancelled) setMemoryCount(res.items.length);
      })
      .catch(() => {
        if (!cancelled) setMemoryCount(null);
      });
    return () => {
      cancelled = true;
    };
  }, [client, memoriesEnabled]);

  const handleSave = async () => {
    if (!client || !canWrite) return;
    const trimmedSecret = apiKey.trim();
    const topK = Math.max(1, Math.min(20, Math.round(draft.topK) || 8));
    const scoreThreshold = Math.max(0, Math.min(1, Number(draft.scoreThreshold) || 0));
    const timeoutMs = Math.max(100, Math.min(60000, Math.round(draft.timeoutMs) || 10000));
    const body: UpdateZenKbConfigRequest = {
      expected_revision: revision,
      enabled: draft.enabled,
      base_url: draft.baseUrl.trim(),
      auth_mode: draft.authMode,
      api_key_env:
        draft.authMode === 'bearer_env' && draft.apiKeyEnv.trim() ? draft.apiKeyEnv.trim() : null,
      ...(trimmedSecret ? { api_key: trimmedSecret } : {}),
      ...(!trimmedSecret && clearSecret ? { clear_secret: true } : {}),
      default_kb_ids: splitListInput(draft.defaultKbIds),
      retrieval: {
        mode: draft.mode,
        top_k: topK,
        score_threshold: Number(scoreThreshold.toFixed(2)),
        timeout_ms: timeoutMs,
        include_citations: draft.includeCitations,
      },
      expected_instance_id: expectedInstanceId.trim() ? expectedInstanceId.trim() : null,
    };

    setSaving(true);
    setNotice(null);
    try {
      const res = await client.updateZenKbConfig(body);
      applyConfigResponse(res);
      setApiKey('');
      setClearSecret(false);
      setNotice({
        kind: 'info',
        text: `Saved ZenKB config (rev ${res.revision})${res.hot_reloaded ? ' · hot-reloaded' : ''}.`,
      });
    } catch (err) {
      if (err instanceof WorkbenchApiError && err.status === 409) {
        await loadConfig();
        setNotice({
          kind: 'warning',
          text: 'ZenKB config revision conflict (409). Reloaded latest settings — please review and save again.',
        });
      } else {
        const msg = err instanceof Error ? err.message : 'Failed to save ZenKB config';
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
    const timeoutMs = Math.max(100, Math.min(60000, Math.round(draft.timeoutMs) || 10000));
    setTesting(true);
    setNotice(null);
    setTestResult(null);
    try {
      const res = await client.testZenKbConfig({
        ...(draft.baseUrl.trim() ? { base_url: draft.baseUrl.trim() } : {}),
        auth_mode: draft.authMode,
        ...(draft.authMode === 'bearer_env' && draft.apiKeyEnv.trim()
          ? { api_key_env: draft.apiKeyEnv.trim() }
          : {}),
        ...(trimmedSecret ? { api_key: trimmedSecret } : {}),
        timeout_ms: timeoutMs,
      });
      setTestResult(res.result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to test ZenKB connection';
      setNotice({ kind: 'error', text: msg });
      reportError(err, msg);
    } finally {
      setTesting(false);
    }
  };

  const handleLoadCollections = async () => {
    if (!client || !canWrite) return;
    setLoadingCollections(true);
    setNotice(null);
    try {
      const res = await client.listZenKbCollections();
      setCollections(res.collections);
      setCollectionsInstanceId(res.instance_id ?? null);
      if (res.instance_id && !expectedInstanceId.trim()) {
        setExpectedInstanceId(res.instance_id);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to load ZenKB collections';
      setNotice({ kind: 'error', text: msg });
      reportError(err, msg);
    } finally {
      setLoadingCollections(false);
    }
  };

  const toggleCollectionId = (id: string) => {
    const current = splitListInput(draft.defaultKbIds);
    const next = current.includes(id)
      ? current.filter((item) => item !== id)
      : [...current, id];
    setDraft({ ...draft, defaultKbIds: next.join(', ') });
  };

  const selectedIds = new Set(splitListInput(draft.defaultKbIds));
  const snippet = formatZenKbSnippet(draft, format);

  const handleOpenMemoryPanel = () => {
    setActiveInspectorTab('memory');
    onClose();
  };

  return (
    <div data-testid="settings-section-zenkb" className="space-y-5 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-slate-600 dark:text-slate-400">
          Connect to a local or remote <strong>ZenKB</strong> HTTP knowledge base service.
        </p>
        <div className="flex items-center gap-1.5">
          {canWrite && (
            <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-600 dark:bg-slate-800 dark:text-slate-300">
              rev {revision}
            </span>
          )}
          <CapabilityBadge enabled={canWrite} flagName="zenkb_config" />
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
          data-testid="zenkb-test-result"
          className={`space-y-1 rounded-md border px-3 py-2 text-[11px] ${
            testResult.ok
              ? 'border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200'
              : 'border-rose-300 bg-rose-50 text-rose-900 dark:border-rose-800 dark:bg-rose-950/50 dark:text-rose-200'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2 font-medium">
            <span>
              Probe: {testResult.status} ({testResult.reason_code})
            </span>
            <span className="font-mono text-[10px]">{testResult.latency_ms}ms</span>
          </div>
          <p>{testResult.message}</p>
          <div className="flex flex-wrap items-center gap-2 font-mono text-[10px]">
            {testResult.service_version && <span>v{testResult.service_version}</span>}
            {testResult.contract_version && <span>contract: {testResult.contract_version}</span>}
            <span>retrieval_ready: {String(testResult.retrieval_ready)}</span>
            {testResult.collection_count !== null && testResult.collection_count !== undefined && (
              <span>collections: {testResult.collection_count}</span>
            )}
          </div>
          {testResult.instance_id && (
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <span className="font-mono text-[10px]">instance: {testResult.instance_id}</span>
              <button
                type="button"
                onClick={() => setExpectedInstanceId(testResult.instance_id!)}
                className="rounded border border-emerald-400 bg-white px-2 py-0.5 text-[10px] font-medium text-emerald-900 hover:bg-emerald-100 dark:border-emerald-700 dark:bg-slate-900 dark:text-emerald-200"
              >
                Pin Instance ID
              </button>
            </div>
          )}
        </div>
      )}

      <section className="space-y-3">
        <div className="flex items-center justify-between rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 dark:border-slate-700 dark:bg-slate-900/70">
          <div className="flex items-center gap-2">
            <Database className="h-4 w-4 text-teal-700 dark:text-teal-400" />
            <div>
              <div className="font-semibold text-slate-800 dark:text-slate-100">
                Enable ZenKB Integration
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                {loadingConfig
                  ? 'Loading current engine configuration...'
                  : 'Retrieve grounded context from ZenKB collections during turns'}
              </div>
            </div>
          </div>
          <input
            type="checkbox"
            aria-label="Enable ZenKB Integration"
            checked={draft.enabled}
            onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })}
            className="h-4 w-4 accent-slate-900 dark:accent-slate-200"
          />
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="space-y-1 sm:col-span-2">
            <span className="block text-[11px] font-medium text-slate-700 dark:text-slate-300">
              ZenKB Base URL
            </span>
            <input
              type="text"
              aria-label="ZenKB Base URL"
              value={draft.baseUrl}
              onChange={(e) => setDraft({ ...draft, baseUrl: e.target.value })}
              placeholder="http://127.0.0.1:8080"
              className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
            />
          </label>

          <label className="space-y-1">
            <span className="block text-[11px] font-medium text-slate-700 dark:text-slate-300">
              Auth Mode
            </span>
            <select
              aria-label="ZenKB Auth Mode"
              value={draft.authMode}
              onChange={(e) =>
                setDraft({ ...draft, authMode: e.target.value as ZenKbConfigDraft['authMode'] })
              }
              className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
            >
              <option value="bearer_env">Bearer Token (env var)</option>
              <option value="bearer_secret">Bearer Token (stored secret)</option>
              <option value="none">None (local trusted)</option>
            </select>
          </label>

          {draft.authMode === 'bearer_env' ? (
            <label className="space-y-1">
              <span className="block text-[11px] font-medium text-slate-700 dark:text-slate-300">
                Token / API Key Env Var
              </span>
              <input
                type="text"
                aria-label="ZenKB API Key Env Var"
                value={draft.apiKeyEnv}
                onChange={(e) => setDraft({ ...draft, apiKeyEnv: e.target.value })}
                placeholder="ZENKB_API_KEY"
                className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
              />
            </label>
          ) : draft.authMode === 'bearer_secret' ? (
            <div className="space-y-1.5">
              <label className="space-y-1">
                <span className="block text-[11px] font-medium text-slate-700 dark:text-slate-300">
                  Bearer Token (write-only)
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
                  aria-label="ZenKB Bearer Token"
                  disabled={!canWrite}
                  value={apiKey}
                  onChange={(e) => {
                    const next = e.target.value;
                    setApiKey(next);
                    if (next.trim()) setClearSecret(false);
                  }}
                  placeholder={hasSecret ? 'Leave blank to keep stored secret' : 'Enter ZenKB bearer token'}
                  className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 disabled:opacity-50 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
                />
              </label>
              {canWrite && hasSecret && (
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
          ) : (
            <div className="flex items-end pb-1.5 text-[11px] text-slate-500 dark:text-slate-400">
              No auth header sent (trusted local instance).
            </div>
          )}

          <label className="space-y-1 sm:col-span-2">
            <span className="block text-[11px] font-medium text-slate-700 dark:text-slate-300">
              Default Knowledge Base / Collection IDs (UUIDs, comma or newline separated)
            </span>
            <input
              type="text"
              aria-label="ZenKB Collection IDs"
              value={draft.defaultKbIds}
              onChange={(e) => setDraft({ ...draft, defaultKbIds: e.target.value })}
              placeholder="11111111-1111-4111-8111-111111111111"
              className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
            />
          </label>

          <label className="space-y-1 sm:col-span-2">
            <span className="block text-[11px] font-medium text-slate-700 dark:text-slate-300">
              Expected Instance ID (optional UUID pin)
            </span>
            <input
              type="text"
              aria-label="ZenKB Expected Instance ID"
              value={expectedInstanceId}
              onChange={(e) => setExpectedInstanceId(e.target.value)}
              placeholder="Auto-filled after Test or Load Collections"
              className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
            />
          </label>

          <label className="space-y-1">
            <span className="block text-[11px] font-medium text-slate-700 dark:text-slate-300">
              Retrieval Mode
            </span>
            <select
              aria-label="ZenKB Retrieval Mode"
              value={draft.mode}
              onChange={(e) =>
                setDraft({ ...draft, mode: e.target.value as ZenKbConfigDraft['mode'] })
              }
              className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
            >
              <option value="hybrid">Hybrid (vector + keyword)</option>
              <option value="vector">Vector similarity</option>
              <option value="keyword">Keyword / BM25</option>
            </select>
          </label>

          <label className="space-y-1">
            <span className="block text-[11px] font-medium text-slate-700 dark:text-slate-300">
              Top-K (1–20)
            </span>
            <input
              type="number"
              min={1}
              max={20}
              value={draft.topK}
              onChange={(e) => setDraft({ ...draft, topK: Number(e.target.value) })}
              className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
            />
          </label>

          <label className="space-y-1">
            <span className="block text-[11px] font-medium text-slate-700 dark:text-slate-300">
              Score Threshold (0–1)
            </span>
            <input
              type="number"
              min={0}
              max={1}
              step={0.05}
              value={draft.scoreThreshold}
              onChange={(e) => setDraft({ ...draft, scoreThreshold: Number(e.target.value) })}
              className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
            />
          </label>

          <label className="space-y-1">
            <span className="block text-[11px] font-medium text-slate-700 dark:text-slate-300">
              Timeout (100–60000 ms)
            </span>
            <input
              type="number"
              min={100}
              max={60000}
              step={500}
              value={draft.timeoutMs}
              onChange={(e) => setDraft({ ...draft, timeoutMs: Number(e.target.value) })}
              className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
            />
          </label>
        </div>

        <label className="flex items-center gap-2 text-[11px] text-slate-700 dark:text-slate-300">
          <input
            type="checkbox"
            checked={draft.includeCitations}
            onChange={(e) => setDraft({ ...draft, includeCitations: e.target.checked })}
            className="h-3.5 w-3.5 accent-slate-900 dark:accent-slate-200"
          />
          <span>Include source citations in retrieved ZenKB context</span>
        </label>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={!canWrite || saving}
            onClick={() => void handleSave()}
            title={canWrite ? 'Save ZenKB configuration' : 'Requires engine flag: zenkb_config'}
            className="rounded-md bg-slate-900 px-3 py-1.5 text-[11px] font-medium text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-white"
          >
            {saving ? 'Saving...' : 'Save ZenKB Config'}
          </button>
          <button
            type="button"
            disabled={!canWrite || testing}
            onClick={() => void handleTest()}
            title={canWrite ? 'Test ZenKB service connection' : 'Requires engine flag: zenkb_config'}
            className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
          >
            {testing ? 'Testing...' : 'Test Connection'}
          </button>
          <button
            type="button"
            disabled={!canWrite || loadingCollections}
            onClick={() => void handleLoadCollections()}
            title={canWrite ? 'List collections from ZenKB' : 'Requires engine flag: zenkb_config'}
            className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
          >
            <RefreshCw className={`h-3 w-3 ${loadingCollections ? 'animate-spin' : ''}`} />
            <span>{loadingCollections ? 'Loading...' : 'Load Collections'}</span>
          </button>
        </div>

        {collections !== null && (
          <div
            data-testid="zenkb-collections-list"
            className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3 dark:border-slate-700 dark:bg-slate-900/70"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="font-semibold text-slate-800 dark:text-slate-100">
                Available Collections ({collections.length})
              </h4>
              {collectionsInstanceId && (
                <span className="font-mono text-[10px] text-slate-500 dark:text-slate-400">
                  instance: {collectionsInstanceId}
                </span>
              )}
            </div>
            {collections.length === 0 ? (
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                No collections returned by ZenKB.
              </p>
            ) : (
              <div className="space-y-1.5">
                {collections.map((col) => (
                  <label
                    key={col.id}
                    className="flex items-center justify-between gap-2 rounded border border-slate-200 bg-white px-2.5 py-1.5 dark:border-slate-700 dark:bg-slate-900"
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <input
                        type="checkbox"
                        checked={selectedIds.has(col.id)}
                        onChange={() => toggleCollectionId(col.id)}
                        className="h-3.5 w-3.5 accent-slate-900 dark:accent-slate-200"
                      />
                      <span className="min-w-0">
                        <span className="block truncate font-medium text-slate-900 dark:text-slate-100">
                          {col.title}
                        </span>
                        <span className="block truncate font-mono text-[10px] text-slate-500 dark:text-slate-400">
                          {col.id}
                        </span>
                      </span>
                    </span>
                    <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                      {col.state}
                    </span>
                  </label>
                ))}
              </div>
            )}
          </div>
        )}

        <ConfigSnippetCard
          title="Generated ZenKB Snippet"
          filenameHint={`zenkb.${format}`}
          format={format}
          onFormatChange={setFormat}
          content={snippet}
          helperText="ZenKB secrets are write-only and never included in generated snippets."
        />
      </section>

      <section className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50 p-3 dark:border-slate-700 dark:bg-slate-900/70">
        <div className="flex items-start gap-2.5">
          <Brain className="mt-0.5 h-4 w-4 shrink-0 text-indigo-600 dark:text-indigo-400" />
          <div>
            <div className="font-semibold text-slate-800 dark:text-slate-100">
              Agent Scoped Memory (Live)
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Separate from ZenKB document collections — stores workspace/session agent memories.
              {memoryCount !== null ? ` Current count: ${memoryCount}.` : ''}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={handleOpenMemoryPanel}
          className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
        >
          <span>Open Memory Panel</span>
          <ArrowUpRight className="h-3.5 w-3.5" />
        </button>
      </section>
    </div>
  );
}
