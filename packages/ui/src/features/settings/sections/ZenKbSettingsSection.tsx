import { useEffect, useState } from 'react';
import { ArrowUpRight, Brain, Database } from 'lucide-react';
import { useWorkbenchStore } from '../../../store/workbenchStore.js';
import { CapabilityBadge } from '../components/CapabilityBadge.js';
import { ConfigSnippetCard } from '../components/ConfigSnippetCard.js';
import {
  formatZenKbSnippet,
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

  const canWrite = Boolean(capabilities?.features.zenkb_config);
  const memoriesEnabled = Boolean(capabilities?.features.memories);

  const [format, setFormat] = useState<SnippetFormat>('toml');
  const [memoryCount, setMemoryCount] = useState<number | null>(null);
  const [draft, setDraft] = useState<ZenKbConfigDraft>({
    enabled: true,
    baseUrl: 'http://127.0.0.1:8080',
    authMode: 'bearer_env',
    apiKeyEnv: 'ZENKB_API_KEY',
    defaultKbIds: 'default',
    mode: 'hybrid',
    topK: 8,
    scoreThreshold: 0.35,
    timeoutMs: 10000,
    includeCitations: true,
  });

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
        <CapabilityBadge enabled={canWrite} flagName="zenkb_config" />
      </div>

      <section className="space-y-3">
        <div className="flex items-center justify-between rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 dark:border-slate-700 dark:bg-slate-900/70">
          <div className="flex items-center gap-2">
            <Database className="h-4 w-4 text-teal-700 dark:text-teal-400" />
            <div>
              <div className="font-semibold text-slate-800 dark:text-slate-100">
                Enable ZenKB Integration
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                Retrieve grounded context from ZenKB collections during turns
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
              <option value="api_key_header_env">X-API-Key Header (env var)</option>
              <option value="none">None (local trusted)</option>
            </select>
          </label>

          <label className="space-y-1">
            <span className="block text-[11px] font-medium text-slate-700 dark:text-slate-300">
              Token / API Key Env Var
            </span>
            <input
              type="text"
              disabled={draft.authMode === 'none'}
              value={draft.apiKeyEnv}
              onChange={(e) => setDraft({ ...draft, apiKeyEnv: e.target.value })}
              placeholder="ZENKB_API_KEY"
              className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 disabled:opacity-50 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
            />
          </label>

          <label className="space-y-1 sm:col-span-2">
            <span className="block text-[11px] font-medium text-slate-700 dark:text-slate-300">
              Default Knowledge Base / Collection IDs (comma or newline separated)
            </span>
            <input
              type="text"
              aria-label="ZenKB Collection IDs"
              value={draft.defaultKbIds}
              onChange={(e) => setDraft({ ...draft, defaultKbIds: e.target.value })}
              placeholder="engineering-docs, product-specs"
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
              Top-K
            </span>
            <input
              type="number"
              min={1}
              max={50}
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
              Timeout (ms)
            </span>
            <input
              type="number"
              min={1000}
              max={120000}
              step={1000}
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
            disabled={!canWrite}
            title={canWrite ? 'Save ZenKB configuration' : 'Requires engine flag: zenkb_config'}
            className="rounded-md bg-slate-900 px-3 py-1.5 text-[11px] font-medium text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-white"
          >
            Save ZenKB Config
          </button>
          <button
            type="button"
            disabled={!canWrite}
            title={canWrite ? 'Test ZenKB service connection' : 'Requires engine flag: zenkb_config'}
            className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
          >
            Test Connection
          </button>
        </div>

        <ConfigSnippetCard
          title="Generated ZenKB Snippet"
          filenameHint={`zenkb.${format}`}
          format={format}
          onFormatChange={setFormat}
          content={snippet}
          helperText="ZenKB secrets stay in environment variables. Saving, collection discovery, and health tests unlock when zen-personal enables zenkb_config."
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
