import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_PREFERENCES,
  PREFERENCES_STORAGE_KEY,
  applyDocumentPreferences,
  loadStoredPreferences,
  resolveTheme,
  sanitizePreferences,
  usePreferencesStore,
} from '../src/store/preferencesStore.js';

describe('preferencesStore', () => {
  beforeEach(() => {
    window.localStorage.clear();
    delete document.documentElement.dataset.zenTheme;
    delete document.documentElement.dataset.zenDensity;
    delete document.documentElement.dataset.zenFontSize;
    usePreferencesStore.setState({
      preferences: { ...DEFAULT_PREFERENCES },
      systemPrefersDark: false,
      resolvedTheme: 'light',
    });
  });

  it('never writes to localStorage during read-only initialization', () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    expect(loadStoredPreferences()).toEqual(DEFAULT_PREFERENCES);
    expect(setItem).not.toHaveBeenCalled();
    expect(window.localStorage.length).toBe(0);
    setItem.mockRestore();
  });

  it('resolves theme modes and updates on system theme changes', () => {
    expect(resolveTheme('light', true)).toBe('light');
    expect(resolveTheme('dark', false)).toBe('dark');
    expect(resolveTheme('system', true)).toBe('dark');
    expect(resolveTheme('system', false)).toBe('light');

    const store = usePreferencesStore.getState();
    store.setTheme('system');
    store.syncSystemTheme(true);
    expect(usePreferencesStore.getState().resolvedTheme).toBe('dark');

    store.setTheme('light');
    expect(usePreferencesStore.getState().resolvedTheme).toBe('light');
    store.syncSystemTheme(true);
    expect(usePreferencesStore.getState().resolvedTheme).toBe('light');

    store.setTheme('dark');
    expect(usePreferencesStore.getState().resolvedTheme).toBe('dark');
    const saved = JSON.parse(window.localStorage.getItem(PREFERENCES_STORAGE_KEY) ?? '{}');
    expect(saved.theme).toBe('dark');
  });

  it('recovers gracefully from corrupt or invalid localStorage payloads', () => {
    window.localStorage.setItem(PREFERENCES_STORAGE_KEY, '{not-json');
    expect(loadStoredPreferences()).toEqual(DEFAULT_PREFERENCES);

    window.localStorage.setItem(
      PREFERENCES_STORAGE_KEY,
      JSON.stringify({ theme: 'neon', fontSize: 'xl', density: 42, submitShortcut: 'space' })
    );
    expect(loadStoredPreferences()).toEqual(DEFAULT_PREFERENCES);

    expect(
      sanitizePreferences({ theme: 'dark', fontSize: 'lg', defaultInspectorOpen: false, apiKey: 'sk-bad' })
    ).toEqual({
      schemaVersion: 1,
      theme: 'dark',
      fontSize: 'lg',
      density: 'comfortable',
      submitShortcut: 'enter',
      defaultInspectorOpen: false,
    });
  });

  it('validates imported JSON, rejects secret-like fields, and exports safely', () => {
    const store = usePreferencesStore.getState();
    expect(store.importPreferencesJson('not json').ok).toBe(false);
    expect(store.importPreferencesJson('[]').ok).toBe(false);
    expect(store.importPreferencesJson(JSON.stringify({ theme: 'invalid' })).ok).toBe(false);
    expect(store.importPreferencesJson(JSON.stringify({ apiKey: 'sk-123' })).ok).toBe(false);
    expect(store.importPreferencesJson(JSON.stringify({ defaultInspectorOpen: 'yes' })).ok).toBe(false);
    expect(window.localStorage.getItem(PREFERENCES_STORAGE_KEY)).toBeNull();

    const imported = store.importPreferencesJson(
      JSON.stringify({
        schemaVersion: 1,
        theme: 'dark',
        fontSize: 'sm',
        density: 'compact',
        submitShortcut: 'mod+enter',
        defaultInspectorOpen: false,
      })
    );
    expect(imported.ok).toBe(true);

    const exported = JSON.parse(usePreferencesStore.getState().exportPreferencesJson());
    expect(exported).toEqual({
      schemaVersion: 1,
      theme: 'dark',
      fontSize: 'sm',
      density: 'compact',
      submitShortcut: 'mod+enter',
      defaultInspectorOpen: false,
    });
  });

  it('applies document dataset attributes and removes storage key on reset', () => {
    const store = usePreferencesStore.getState();
    store.setTheme('dark');
    store.setDensity('compact');
    store.setFontSize('lg');

    const updated = usePreferencesStore.getState();
    applyDocumentPreferences(updated.preferences, updated.resolvedTheme);
    expect(document.documentElement.dataset.zenTheme).toBe('dark');
    expect(document.documentElement.dataset.zenDensity).toBe('compact');
    expect(document.documentElement.dataset.zenFontSize).toBe('lg');
    expect(window.localStorage.getItem(PREFERENCES_STORAGE_KEY)).not.toBeNull();

    store.resetPreferences();
    expect(window.localStorage.getItem(PREFERENCES_STORAGE_KEY)).toBeNull();
    expect(usePreferencesStore.getState().preferences).toEqual(DEFAULT_PREFERENCES);
  });
});
