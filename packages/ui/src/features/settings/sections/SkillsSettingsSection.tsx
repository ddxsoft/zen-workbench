import { useState } from 'react';
import { ArrowUpRight, Layers, RefreshCw, Trash2 } from 'lucide-react';
import { WorkbenchApiError } from '@zen-agent/workbench-sdk';
import { useWorkbenchStore } from '../../../store/workbenchStore.js';
import { CapabilityBadge } from '../components/CapabilityBadge.js';
import { ConfigSnippetCard } from '../components/ConfigSnippetCard.js';
import {
  formatSkillsConfigSnippet,
  type SkillsConfigDraft,
  type SnippetFormat,
} from '../configGenerators.js';

export interface SkillsSettingsSectionProps {
  onClose: () => void;
}

export function SkillsSettingsSection({ onClose }: SkillsSettingsSectionProps) {
  const client = useWorkbenchStore((s) => s.client);
  const capabilities = useWorkbenchStore((s) => s.capabilities);
  const activeSessionId = useWorkbenchStore((s) => s.activeSessionId);
  const skillCatalog = useWorkbenchStore((s) => s.skillCatalog);
  const sessionSkills = useWorkbenchStore((s) => s.sessionSkills);
  const refreshCore = useWorkbenchStore((s) => s.refreshCore);
  const refreshActiveSession = useWorkbenchStore((s) => s.refreshActiveSession);
  const setActiveInspectorTab = useWorkbenchStore((s) => s.setActiveInspectorTab);
  const reportError = useWorkbenchStore((s) => s.reportError);

  const canWrite = Boolean(capabilities?.features.skills_config_write);

  const [refreshing, setRefreshing] = useState(false);
  const [detaching, setDetaching] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: 'info' | 'warning' | 'error'; text: string } | null>(
    null
  );
  const [format, setFormat] = useState<SnippetFormat>('toml');
  const [draft, setDraft] = useState<SkillsConfigDraft>({
    extraDirs: '',
    autoRefreshCatalog: true,
    defaultWorkspaceSkills: '',
  });

  const handleRefreshCatalog = async () => {
    if (!client) return;
    setRefreshing(true);
    setNotice(null);
    try {
      const res = await client.listSkillCatalog({ refresh: true });
      useWorkbenchStore.setState({ skillCatalog: res.items });
      await refreshCore();
      setNotice({ kind: 'info', text: `Refreshed skill catalog (${res.items.length} entries).` });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to refresh skill catalog';
      setNotice({ kind: 'error', text: msg });
      reportError(err, msg);
    } finally {
      setRefreshing(false);
    }
  };

  const handleDetach = async (skillName: string) => {
    if (!client || !activeSessionId || !sessionSkills) return;
    setDetaching(skillName);
    setNotice(null);
    try {
      await client.detachSessionSkill(activeSessionId, skillName, sessionSkills.revision);
      await refreshActiveSession();
      setNotice({ kind: 'info', text: `Detached skill "${skillName}" from active session.` });
    } catch (err) {
      if (err instanceof WorkbenchApiError && err.status === 409) {
        setNotice({
          kind: 'warning',
          text: 'Skill revision changed (409). Refreshed latest state.',
        });
        await refreshActiveSession();
      } else {
        const msg = err instanceof Error ? err.message : 'Failed to detach skill';
        setNotice({ kind: 'error', text: msg });
        reportError(err, msg);
      }
    } finally {
      setDetaching(null);
    }
  };

  const snippet = formatSkillsConfigSnippet(draft, format);

  return (
    <div data-testid="settings-section-skills" className="space-y-5 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-slate-600 dark:text-slate-400">
          Inspect workspace skill catalog, manage active session attachments, and draft discovery
          settings.
        </p>
        <div className="flex items-center gap-1.5">
          <CapabilityBadge enabled liveLabel="Catalog Live" />
          <CapabilityBadge enabled={canWrite} flagName="skills_config_write" />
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

      <section className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="flex items-center gap-1.5 font-semibold text-slate-800 dark:text-slate-100">
            <Layers className="h-3.5 w-3.5" />
            <span>Workspace Catalog ({skillCatalog.length})</span>
          </h3>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={refreshing}
              onClick={() => void handleRefreshCatalog()}
              className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
            >
              <RefreshCw className={`h-3 w-3 ${refreshing ? 'animate-spin' : ''}`} />
              <span>{refreshing ? 'Refreshing...' : 'Refresh Catalog'}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setActiveInspectorTab('skills');
                onClose();
              }}
              className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
            >
              <span>Open Skills Tab</span>
              <ArrowUpRight className="h-3 w-3" />
            </button>
          </div>
        </div>

        <div className="max-h-48 space-y-1.5 overflow-y-auto rounded-lg border border-slate-200 bg-white p-2 dark:border-slate-700 dark:bg-slate-900">
          {skillCatalog.length === 0 && (
            <p className="p-2 text-[11px] text-slate-400">No skills found in workspace catalog.</p>
          )}
          {skillCatalog.map((entry) => (
            <div
              key={entry.skill_name}
              className="rounded border border-slate-200 bg-slate-50/70 p-2 dark:border-slate-700 dark:bg-slate-800/60"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-mono text-[11px] font-medium text-slate-900 dark:text-slate-100">
                  {entry.display_name || entry.skill_name}
                </span>
                <div className="flex items-center gap-1">
                  {entry.package_version && (
                    <span className="rounded bg-slate-200 px-1.5 py-0.5 font-mono text-[10px] text-slate-700 dark:bg-slate-700 dark:text-slate-200">
                      v{entry.package_version}
                    </span>
                  )}
                  <span
                    className={`rounded px-1.5 py-0.5 text-[10px] ${
                      entry.is_attachable
                        ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                        : 'bg-slate-200 text-slate-600 dark:bg-slate-700 dark:text-slate-300'
                    }`}
                  >
                    {entry.is_attachable ? 'attachable' : 'readonly'}
                  </span>
                </div>
              </div>
              {entry.description && (
                <p className="mt-1 text-[11px] text-slate-600 dark:text-slate-400">
                  {entry.description}
                </p>
              )}
            </div>
          ))}
        </div>
      </section>

      {activeSessionId && sessionSkills && (
        <section className="space-y-2">
          <h3 className="font-semibold text-slate-800 dark:text-slate-100">
            Attached to Active Session ({sessionSkills.active.length})
          </h3>
          {sessionSkills.active.length === 0 ? (
            <p className="text-[11px] text-slate-400">No skills attached to this session.</p>
          ) : (
            <div className="space-y-1.5">
              {sessionSkills.active.map((att) => (
                <div
                  key={att.skill_name}
                  className="flex items-center justify-between gap-2 rounded-md border border-slate-200 bg-white px-3 py-2 dark:border-slate-700 dark:bg-slate-900"
                >
                  <span className="truncate font-mono text-[11px] font-medium text-slate-900 dark:text-slate-100">
                    {att.skill_name}
                  </span>
                  <button
                    type="button"
                    disabled={detaching !== null}
                    onClick={() => void handleDetach(att.skill_name)}
                    className="inline-flex items-center gap-1 rounded border border-rose-300 bg-white px-2 py-0.5 text-[10px] text-rose-700 hover:bg-rose-50 disabled:opacity-50 dark:border-rose-800 dark:bg-slate-900 dark:text-rose-300 dark:hover:bg-rose-950/50"
                  >
                    <Trash2 className="h-3 w-3" />
                    <span>{detaching === att.skill_name ? 'Detaching...' : 'Detach'}</span>
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      <section className="space-y-3 border-t border-slate-200 pt-4 dark:border-slate-700">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-semibold text-slate-800 dark:text-slate-100">
            Discovery & Default Skills Config
          </h3>
          <button
            type="button"
            disabled={!canWrite}
            title={
              canWrite ? 'Save skills config' : 'Requires engine capability flag: skills_config_write'
            }
            className="rounded-md bg-slate-900 px-3 py-1 text-[11px] font-medium text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-white"
          >
            Save Skills Config
          </button>
        </div>

        <div className="grid grid-cols-1 gap-3">
          <label className="space-y-1">
            <span className="block text-[11px] font-medium text-slate-700 dark:text-slate-300">
              Extra Skill Directories (comma or newline separated)
            </span>
            <input
              type="text"
              value={draft.extraDirs}
              onChange={(e) => setDraft({ ...draft, extraDirs: e.target.value })}
              placeholder="./team-skills, ~/.zen-agent/skills"
              className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
            />
          </label>
          <label className="space-y-1">
            <span className="block text-[11px] font-medium text-slate-700 dark:text-slate-300">
              Default Workspace Skills
            </span>
            <input
              type="text"
              value={draft.defaultWorkspaceSkills}
              onChange={(e) => setDraft({ ...draft, defaultWorkspaceSkills: e.target.value })}
              placeholder="code-review, docs-helper"
              className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
            />
          </label>
          <label className="flex items-center gap-2 text-[11px] text-slate-700 dark:text-slate-300">
            <input
              type="checkbox"
              checked={draft.autoRefreshCatalog}
              onChange={(e) => setDraft({ ...draft, autoRefreshCatalog: e.target.checked })}
              className="h-3.5 w-3.5 accent-slate-900 dark:accent-slate-200"
            />
            <span>Auto-refresh skill catalog when opening sessions</span>
          </label>
        </div>

        <ConfigSnippetCard
          title="Generated Skills Config Snippet"
          filenameHint={`skills.${format}`}
          format={format}
          onFormatChange={setFormat}
          content={snippet}
          helperText="Direct editing unlocks automatically when zen-personal enables skills_config_write."
        />
      </section>
    </div>
  );
}
