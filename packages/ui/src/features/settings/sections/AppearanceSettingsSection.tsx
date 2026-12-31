import { useState } from 'react';
import { Download, Monitor, Moon, RotateCcw, Sun, Upload } from 'lucide-react';
import {
  usePreferencesStore,
  type DensityPreference,
  type FontSizePreference,
  type SubmitShortcutPreference,
  type ThemeMode,
} from '../../../store/preferencesStore.js';
import { CapabilityBadge } from '../components/CapabilityBadge.js';

const THEME_OPTIONS: Array<{ value: ThemeMode; label: string; desc: string; icon: typeof Sun }> = [
  { value: 'light', label: 'Light', desc: 'Crisp light surface', icon: Sun },
  { value: 'dark', label: 'Dark', desc: 'Low-glare dark mode', icon: Moon },
  { value: 'system', label: 'System', desc: 'Match OS setting', icon: Monitor },
];

export function AppearanceSettingsSection() {
  const preferences = usePreferencesStore((s) => s.preferences);
  const resolvedTheme = usePreferencesStore((s) => s.resolvedTheme);
  const setTheme = usePreferencesStore((s) => s.setTheme);
  const setFontSize = usePreferencesStore((s) => s.setFontSize);
  const setDensity = usePreferencesStore((s) => s.setDensity);
  const setSubmitShortcut = usePreferencesStore((s) => s.setSubmitShortcut);
  const setDefaultInspectorOpen = usePreferencesStore((s) => s.setDefaultInspectorOpen);
  const exportPreferencesJson = usePreferencesStore((s) => s.exportPreferencesJson);
  const importPreferencesJson = usePreferencesStore((s) => s.importPreferencesJson);
  const resetPreferences = usePreferencesStore((s) => s.resetPreferences);

  const [importDraft, setImportDraft] = useState('');
  const [showImport, setShowImport] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'success' | 'error'; text: string } | null>(
    null
  );

  const handleExport = () => {
    const json = exportPreferencesJson();
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'zen-workbench-preferences.json';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    setFeedback({ kind: 'success', text: 'Preferences JSON exported.' });
  };

  const handleImport = () => {
    const res = importPreferencesJson(importDraft);
    if (!res.ok) {
      setFeedback({ kind: 'error', text: res.error });
      return;
    }
    setImportDraft('');
    setShowImport(false);
    setFeedback({ kind: 'success', text: 'Preferences imported and applied.' });
  };

  const handleReset = () => {
    resetPreferences();
    setFeedback({ kind: 'success', text: 'Preferences reset to defaults.' });
  };

  return (
    <div data-testid="settings-section-appearance" className="space-y-5 text-xs">
      <div className="flex items-center justify-between gap-2">
        <p className="text-slate-600 dark:text-slate-400">
          Stored locally in this browser/WebView. Active resolved theme:{' '}
          <span className="font-mono font-medium text-slate-900 dark:text-slate-100">
            {resolvedTheme}
          </span>
        </p>
        <CapabilityBadge enabled liveLabel="Live · Local" />
      </div>

      <section className="space-y-2">
        <h3 className="font-semibold text-slate-800 dark:text-slate-100">Theme Mode</h3>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          {THEME_OPTIONS.map((opt) => {
            const Icon = opt.icon;
            const active = preferences.theme === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                aria-pressed={active}
                data-testid={`theme-option-${opt.value}`}
                onClick={() => setTheme(opt.value)}
                className={`flex items-start gap-2.5 rounded-lg border p-3 text-left transition ${
                  active
                    ? 'border-slate-900 bg-slate-900/5 ring-1 ring-slate-900 dark:border-slate-100 dark:bg-slate-800 dark:ring-slate-100'
                    : 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:hover:border-slate-600 dark:hover:bg-slate-800/80'
                }`}
              >
                <Icon className="mt-0.5 h-4 w-4 shrink-0 text-slate-700 dark:text-slate-200" />
                <div>
                  <div className="font-semibold text-slate-900 dark:text-slate-100">{opt.label}</div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">{opt.desc}</div>
                </div>
              </button>
            );
          })}
        </div>
      </section>

      <section className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <label className="space-y-1.5">
          <span className="block font-semibold text-slate-800 dark:text-slate-100">Font Size</span>
          <select
            aria-label="Font Size"
            value={preferences.fontSize}
            onChange={(e) => setFontSize(e.target.value as FontSizePreference)}
            className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-slate-900 focus:outline-none dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100 dark:focus:border-slate-400"
          >
            <option value="sm">Small (12px)</option>
            <option value="md">Default (13px)</option>
            <option value="lg">Large (14px)</option>
          </select>
        </label>

        <label className="space-y-1.5">
          <span className="block font-semibold text-slate-800 dark:text-slate-100">
            Layout Density
          </span>
          <select
            aria-label="Layout Density"
            value={preferences.density}
            onChange={(e) => setDensity(e.target.value as DensityPreference)}
            className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-slate-900 focus:outline-none dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100 dark:focus:border-slate-400"
          >
            <option value="comfortable">Comfortable</option>
            <option value="compact">Compact</option>
          </select>
        </label>

        <label className="space-y-1.5">
          <span className="block font-semibold text-slate-800 dark:text-slate-100">
            Send Shortcut
          </span>
          <select
            aria-label="Send Shortcut"
            value={preferences.submitShortcut}
            onChange={(e) => setSubmitShortcut(e.target.value as SubmitShortcutPreference)}
            className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-slate-900 focus:outline-none dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100 dark:focus:border-slate-400"
          >
            <option value="enter">Enter sends (Shift+Enter newline)</option>
            <option value="mod+enter">Ctrl/Cmd+Enter sends (Enter newline)</option>
          </select>
        </label>

        <div className="flex items-center justify-between rounded-md border border-slate-200 bg-slate-50 px-3 py-2 dark:border-slate-700 dark:bg-slate-900/70">
          <div>
            <div className="font-semibold text-slate-800 dark:text-slate-100">
              Open Inspector on Startup
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400">
              Initial right-hand panel state
            </div>
          </div>
          <input
            type="checkbox"
            aria-label="Open Inspector on Startup"
            checked={preferences.defaultInspectorOpen}
            onChange={(e) => setDefaultInspectorOpen(e.target.checked)}
            className="h-4 w-4 accent-slate-900 dark:accent-slate-200"
          />
        </div>
      </section>

      <section className="space-y-2.5 border-t border-slate-200 pt-4 dark:border-slate-700">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="font-semibold text-slate-800 dark:text-slate-100">
              Backup & Reset Preferences
            </h3>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Preferences exports never contain API keys or bootstrap tokens.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={handleExport}
              className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
            >
              <Download className="h-3.5 w-3.5" />
              <span>Export JSON</span>
            </button>
            <button
              type="button"
              onClick={() => setShowImport((prev) => !prev)}
              className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
            >
              <Upload className="h-3.5 w-3.5" />
              <span>Import JSON</span>
            </button>
            <button
              type="button"
              onClick={handleReset}
              className="inline-flex items-center gap-1 rounded-md border border-rose-300 bg-white px-2.5 py-1 text-[11px] font-medium text-rose-700 hover:bg-rose-50 dark:border-rose-800 dark:bg-slate-900 dark:text-rose-300 dark:hover:bg-rose-950/50"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>Reset Defaults</span>
            </button>
          </div>
        </div>

        {showImport && (
          <div className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3 dark:border-slate-700 dark:bg-slate-900/70">
            <textarea
              rows={5}
              aria-label="Preferences JSON payload"
              value={importDraft}
              onChange={(e) => setImportDraft(e.target.value)}
              placeholder='{"schemaVersion":1,"theme":"dark","fontSize":"md","density":"compact"}'
              className="w-full rounded-md border border-slate-300 bg-white p-2 font-mono text-[11px] text-slate-900 focus:border-slate-900 focus:outline-none dark:border-slate-600 dark:bg-slate-950 dark:text-slate-100"
            />
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleImport}
                className="rounded-md bg-slate-900 px-3 py-1 text-[11px] font-medium text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-white"
              >
                Validate & Apply
              </button>
              <button
                type="button"
                onClick={() => setShowImport(false)}
                className="rounded-md border border-slate-300 px-2.5 py-1 text-[11px] text-slate-600 hover:bg-slate-100 dark:border-slate-600 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {feedback && (
          <p
            role={feedback.kind === 'error' ? 'alert' : 'status'}
            className={`rounded-md border px-2.5 py-1.5 text-[11px] ${
              feedback.kind === 'error'
                ? 'border-rose-300 bg-rose-50 text-rose-800 dark:border-rose-800 dark:bg-rose-950/50 dark:text-rose-200'
                : 'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200'
            }`}
          >
            {feedback.text}
          </p>
        )}
      </section>
    </div>
  );
}
