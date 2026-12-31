import { useState } from 'react';
import { useWorkbenchStore } from '../../../store/workbenchStore.js';
import { CapabilityBadge } from '../components/CapabilityBadge.js';
import { ConfigSnippetCard } from '../components/ConfigSnippetCard.js';
import {
  formatWebSearchSnippet,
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
  const capabilities = useWorkbenchStore((s) => s.capabilities);
  const canWrite = Boolean(capabilities?.features.web_search_config);

  const [format, setFormat] = useState<SnippetFormat>('toml');
  const [draft, setDraft] = useState<WebSearchConfigDraft>({
    enabled: true,
    provider: 'tavily',
    endpoint: DEFAULT_ENDPOINTS.tavily,
    apiKeyEnv: 'TAVILY_API_KEY',
    maxResults: 5,
    safeSearch: 'moderate',
    allowedDomains: '',
    blockedDomains: '',
  });

  const snippet = formatWebSearchSnippet(draft, format);

  return (
    <div data-testid="settings-section-web-search" className="space-y-4 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-slate-600 dark:text-slate-400">
          Configure external web search provider, result limits, and domain rules.
        </p>
        <CapabilityBadge enabled={canWrite} flagName="web_search_config" />
      </div>

      <div className="flex items-center justify-between rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 dark:border-slate-700 dark:bg-slate-900/70">
        <div>
          <div className="font-semibold text-slate-800 dark:text-slate-100">Enable Web Search</div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400">
            Allow agents to query configured external search engines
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
            <option value="brave">Brave Search</option>
            <option value="serper">Serper (Google)</option>
            <option value="searxng">SearXNG (Self-hosted)</option>
            <option value="custom">Custom HTTP</option>
          </select>
        </label>

        <label className="space-y-1">
          <span className="block text-[11px] font-medium text-slate-700 dark:text-slate-300">
            API Key Env Var
          </span>
          <input
            type="text"
            value={draft.apiKeyEnv}
            onChange={(e) => setDraft({ ...draft, apiKeyEnv: e.target.value })}
            placeholder="TAVILY_API_KEY"
            className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
          />
        </label>

        <label className="space-y-1 sm:col-span-2">
          <span className="block text-[11px] font-medium text-slate-700 dark:text-slate-300">
            Endpoint URL
          </span>
          <input
            type="text"
            value={draft.endpoint}
            onChange={(e) => setDraft({ ...draft, endpoint: e.target.value })}
            className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
          />
        </label>

        <label className="space-y-1">
          <span className="block text-[11px] font-medium text-slate-700 dark:text-slate-300">
            Max Results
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
          disabled={!canWrite}
          title={canWrite ? 'Save web search config' : 'Requires engine flag: web_search_config'}
          className="rounded-md bg-slate-900 px-3 py-1.5 text-[11px] font-medium text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-white"
        >
          Save Web Search Config
        </button>
        <button
          type="button"
          disabled={!canWrite}
          title={canWrite ? 'Test connectivity' : 'Requires engine flag: web_search_config'}
          className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
        >
          Test Connectivity
        </button>
      </div>

      <ConfigSnippetCard
        title="Generated Web Search Snippet"
        filenameHint={`web-search.${format}`}
        format={format}
        onFormatChange={setFormat}
        content={snippet}
        helperText="API keys stay in environment variables. Direct saving and connectivity tests unlock when zen-personal enables web_search_config."
      />
    </div>
  );
}
