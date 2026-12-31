import { create } from 'zustand';

export const PREFERENCES_STORAGE_KEY = 'zen-workbench:preferences:v1';

export type ThemeMode = 'light' | 'dark' | 'system';
export type ResolvedTheme = 'light' | 'dark';
export type FontSizePreference = 'sm' | 'md' | 'lg';
export type DensityPreference = 'comfortable' | 'compact';
export type SubmitShortcutPreference = 'enter' | 'mod+enter';

export interface WorkbenchPreferences {
  schemaVersion: 1;
  theme: ThemeMode;
  fontSize: FontSizePreference;
  density: DensityPreference;
  submitShortcut: SubmitShortcutPreference;
  defaultInspectorOpen: boolean;
}

export const DEFAULT_PREFERENCES: WorkbenchPreferences = {
  schemaVersion: 1,
  theme: 'system',
  fontSize: 'md',
  density: 'comfortable',
  submitShortcut: 'enter',
  defaultInspectorOpen: true,
};

const VALID_THEMES = new Set<ThemeMode>(['light', 'dark', 'system']);
const VALID_FONT_SIZES = new Set<FontSizePreference>(['sm', 'md', 'lg']);
const VALID_DENSITIES = new Set<DensityPreference>(['comfortable', 'compact']);
const VALID_SHORTCUTS = new Set<SubmitShortcutPreference>(['enter', 'mod+enter']);
const FORBIDDEN_SECRET_KEYS = /^(api[-_]?key|token|secret|password|bearer|authorization|credential)/i;

export function getSystemPrefersDark(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  try {
    return window.matchMedia('(prefers-color-scheme: dark)').matches;
  } catch {
    return false;
  }
}

export function resolveTheme(theme: ThemeMode, systemPrefersDark: boolean): ResolvedTheme {
  if (theme === 'dark') return 'dark';
  if (theme === 'light') return 'light';
  return systemPrefersDark ? 'dark' : 'light';
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function sanitizePreferences(input: unknown): WorkbenchPreferences {
  if (!isPlainObject(input)) {
    return { ...DEFAULT_PREFERENCES };
  }
  const theme =
    typeof input.theme === 'string' && VALID_THEMES.has(input.theme as ThemeMode)
      ? (input.theme as ThemeMode)
      : DEFAULT_PREFERENCES.theme;
  const fontSize =
    typeof input.fontSize === 'string' && VALID_FONT_SIZES.has(input.fontSize as FontSizePreference)
      ? (input.fontSize as FontSizePreference)
      : DEFAULT_PREFERENCES.fontSize;
  const density =
    typeof input.density === 'string' && VALID_DENSITIES.has(input.density as DensityPreference)
      ? (input.density as DensityPreference)
      : DEFAULT_PREFERENCES.density;
  const submitShortcut =
    typeof input.submitShortcut === 'string' &&
    VALID_SHORTCUTS.has(input.submitShortcut as SubmitShortcutPreference)
      ? (input.submitShortcut as SubmitShortcutPreference)
      : DEFAULT_PREFERENCES.submitShortcut;
  const defaultInspectorOpen =
    typeof input.defaultInspectorOpen === 'boolean'
      ? input.defaultInspectorOpen
      : DEFAULT_PREFERENCES.defaultInspectorOpen;

  return {
    schemaVersion: 1,
    theme,
    fontSize,
    density,
    submitShortcut,
    defaultInspectorOpen,
  };
}

/**
 * Strictly read-only load from localStorage. Never writes defaults on mount so
 * initial page loads leave browser storage untouched.
 */
export function loadStoredPreferences(): WorkbenchPreferences {
  if (typeof window === 'undefined') {
    return { ...DEFAULT_PREFERENCES };
  }
  try {
    const raw = window.localStorage.getItem(PREFERENCES_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_PREFERENCES };
    return sanitizePreferences(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_PREFERENCES };
  }
}

function persistPreferences(prefs: WorkbenchPreferences): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(PREFERENCES_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore quota / restricted storage errors.
  }
}

function removeStoredPreferences(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(PREFERENCES_STORAGE_KEY);
  } catch {
    // Ignore restricted storage errors.
  }
}

export function applyDocumentPreferences(
  prefs: WorkbenchPreferences,
  resolvedTheme: ResolvedTheme
): void {
  if (typeof document === 'undefined' || !document.documentElement) return;
  const root = document.documentElement;
  root.dataset.zenTheme = resolvedTheme;
  root.dataset.zenDensity = prefs.density;
  root.dataset.zenFontSize = prefs.fontSize;
}

export function subscribeSystemTheme(onChange: (prefersDark: boolean) => void): () => void {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return () => {};
  }
  try {
    const mql = window.matchMedia('(prefers-color-scheme: dark)');
    const handler = (event: MediaQueryListEvent) => {
      onChange(event.matches);
    };
    if (typeof mql.addEventListener === 'function') {
      mql.addEventListener('change', handler);
      return () => mql.removeEventListener('change', handler);
    }
    if (typeof mql.addListener === 'function') {
      mql.addListener(handler);
      return () => mql.removeListener(handler);
    }
  } catch {
    // Ignore matchMedia failures.
  }
  return () => {};
}

export type ImportPreferencesResult = { ok: true; preferences: WorkbenchPreferences } | { ok: false; error: string };

function validateImportedPreferences(raw: string): ImportPreferencesResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, error: 'Invalid JSON syntax.' };
  }
  if (!isPlainObject(parsed)) {
    return { ok: false, error: 'Preferences file must contain a JSON object.' };
  }
  for (const key of Object.keys(parsed)) {
    if (FORBIDDEN_SECRET_KEYS.test(key)) {
      return {
        ok: false,
        error: `Refused to import secret-like field "${key}". Preferences cannot store credentials.`,
      };
    }
  }
  if (parsed.schemaVersion !== undefined && parsed.schemaVersion !== 1) {
    return { ok: false, error: `Unsupported schemaVersion: ${String(parsed.schemaVersion)}.` };
  }
  if (
    parsed.theme !== undefined &&
    (typeof parsed.theme !== 'string' || !VALID_THEMES.has(parsed.theme as ThemeMode))
  ) {
    return { ok: false, error: 'Invalid theme value. Expected "light", "dark", or "system".' };
  }
  if (
    parsed.fontSize !== undefined &&
    (typeof parsed.fontSize !== 'string' || !VALID_FONT_SIZES.has(parsed.fontSize as FontSizePreference))
  ) {
    return { ok: false, error: 'Invalid fontSize value. Expected "sm", "md", or "lg".' };
  }
  if (
    parsed.density !== undefined &&
    (typeof parsed.density !== 'string' || !VALID_DENSITIES.has(parsed.density as DensityPreference))
  ) {
    return { ok: false, error: 'Invalid density value. Expected "comfortable" or "compact".' };
  }
  if (
    parsed.submitShortcut !== undefined &&
    (typeof parsed.submitShortcut !== 'string' ||
      !VALID_SHORTCUTS.has(parsed.submitShortcut as SubmitShortcutPreference))
  ) {
    return { ok: false, error: 'Invalid submitShortcut value. Expected "enter" or "mod+enter".' };
  }
  if (parsed.defaultInspectorOpen !== undefined && typeof parsed.defaultInspectorOpen !== 'boolean') {
    return { ok: false, error: 'Invalid defaultInspectorOpen value. Expected a boolean.' };
  }
  return { ok: true, preferences: sanitizePreferences(parsed) };
}

export interface PreferencesStoreState {
  preferences: WorkbenchPreferences;
  systemPrefersDark: boolean;
  resolvedTheme: ResolvedTheme;

  setTheme: (theme: ThemeMode) => void;
  setFontSize: (fontSize: FontSizePreference) => void;
  setDensity: (density: DensityPreference) => void;
  setSubmitShortcut: (submitShortcut: SubmitShortcutPreference) => void;
  setDefaultInspectorOpen: (open: boolean) => void;
  syncSystemTheme: (prefersDark: boolean) => void;
  exportPreferencesJson: () => string;
  importPreferencesJson: (raw: string) => ImportPreferencesResult;
  resetPreferences: () => void;
}

const initialPrefs = loadStoredPreferences();
const initialSystemDark = getSystemPrefersDark();

export const usePreferencesStore = create<PreferencesStoreState>((set, get) => {
  const update = (patch: Partial<WorkbenchPreferences>) => {
    const nextPrefs = sanitizePreferences({ ...get().preferences, ...patch });
    const resolvedTheme = resolveTheme(nextPrefs.theme, get().systemPrefersDark);
    persistPreferences(nextPrefs);
    set({ preferences: nextPrefs, resolvedTheme });
  };

  return {
    preferences: initialPrefs,
    systemPrefersDark: initialSystemDark,
    resolvedTheme: resolveTheme(initialPrefs.theme, initialSystemDark),

    setTheme: (theme) => update({ theme }),
    setFontSize: (fontSize) => update({ fontSize }),
    setDensity: (density) => update({ density }),
    setSubmitShortcut: (submitShortcut) => update({ submitShortcut }),
    setDefaultInspectorOpen: (defaultInspectorOpen) => update({ defaultInspectorOpen }),

    syncSystemTheme: (prefersDark) => {
      set((state) => ({
        systemPrefersDark: prefersDark,
        resolvedTheme: resolveTheme(state.preferences.theme, prefersDark),
      }));
    },

    exportPreferencesJson: () => JSON.stringify(get().preferences, null, 2),

    importPreferencesJson: (raw) => {
      const result = validateImportedPreferences(raw);
      if (!result.ok) return result;
      persistPreferences(result.preferences);
      set((state) => ({
        preferences: result.preferences,
        resolvedTheme: resolveTheme(result.preferences.theme, state.systemPrefersDark),
      }));
      return result;
    },

    resetPreferences: () => {
      removeStoredPreferences();
      set((state) => ({
        preferences: { ...DEFAULT_PREFERENCES },
        resolvedTheme: resolveTheme(DEFAULT_PREFERENCES.theme, state.systemPrefersDark),
      }));
    },
  };
});
