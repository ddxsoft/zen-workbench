import type { ReactNode } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import {
  Cpu,
  Database,
  Globe,
  Layers,
  Palette,
  Plug,
  Shield,
  X,
} from 'lucide-react';
import type { WorkbenchHostPlugin, WorkbenchPluginSettingsGroup } from '../../plugins/types.js';
import { usePreferencesStore } from '../../store/preferencesStore.js';
import { useWorkbenchStore } from '../../store/workbenchStore.js';
import { AppearanceSettingsSection } from './sections/AppearanceSettingsSection.js';
import { LlmSettingsSection } from './sections/LlmSettingsSection.js';
import { McpSettingsSection } from './sections/McpSettingsSection.js';
import { SecurityOpsSettingsSection } from './sections/SecurityOpsSettingsSection.js';
import { SkillsSettingsSection } from './sections/SkillsSettingsSection.js';
import { WebSearchSettingsSection } from './sections/WebSearchSettingsSection.js';
import { ZenKbSettingsSection } from './sections/ZenKbSettingsSection.js';

export interface SettingsDialogProps {
  plugins?: WorkbenchHostPlugin[];
  portalContainer?: HTMLElement | null;
}

interface ResolvedSection {
  id: string;
  label: string;
  description: string;
  group: WorkbenchPluginSettingsGroup;
  icon: ReactNode;
  render: (ctx: { close: () => void }) => ReactNode;
}

const GROUPS: Array<{ id: WorkbenchPluginSettingsGroup; label: string }> = [
  { id: 'general', label: 'General' },
  { id: 'capabilities', label: 'Model & Capabilities' },
  { id: 'system', label: 'System & Host' },
];

const BUILTIN_SECTIONS: ResolvedSection[] = [
  {
    id: 'appearance',
    label: 'Appearance & General',
    description: 'Theme mode, typography, layout density, shortcuts, and local backup.',
    group: 'general',
    icon: <Palette className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />,
    render: () => <AppearanceSettingsSection />,
  },
  {
    id: 'llm',
    label: 'LLM & Providers',
    description: 'Active provider status, live switching, and profile snippet builder.',
    group: 'capabilities',
    icon: <Cpu className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />,
    render: () => <LlmSettingsSection />,
  },
  {
    id: 'web-search',
    label: 'Web Search',
    description: 'External search engine provider, limits, and domain policies.',
    group: 'capabilities',
    icon: <Globe className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />,
    render: () => <WebSearchSettingsSection />,
  },
  {
    id: 'zenkb',
    label: 'Knowledge Base (ZenKB)',
    description: 'ZenKB HTTP service connection, retrieval tuning, and memory link.',
    group: 'capabilities',
    icon: <Database className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />,
    render: ({ close }) => <ZenKbSettingsSection onClose={close} />,
  },
  {
    id: 'skills',
    label: 'Skills',
    description: 'Workspace skill catalog, active attachments, and discovery config.',
    group: 'capabilities',
    icon: <Layers className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />,
    render: ({ close }) => <SkillsSettingsSection onClose={close} />,
  },
  {
    id: 'mcp',
    label: 'MCP Servers',
    description: 'Health checks, grant governance, and TOML server builder.',
    group: 'capabilities',
    icon: <Plug className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />,
    render: ({ close }) => <McpSettingsSection onClose={close} />,
  },
  {
    id: 'security',
    label: 'Security & Ops',
    description: 'Remembered approvals, ExecPolicy digest, and engine capabilities.',
    group: 'system',
    icon: <Shield className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />,
    render: () => <SecurityOpsSettingsSection />,
  },
];

export function SettingsDialog({ plugins = [], portalContainer }: SettingsDialogProps) {
  const settingsOpen = useWorkbenchStore((s) => s.settingsOpen);
  const activeSettingsSection = useWorkbenchStore((s) => s.activeSettingsSection);
  const setActiveSettingsSection = useWorkbenchStore((s) => s.setActiveSettingsSection);
  const closeSettings = useWorkbenchStore((s) => s.closeSettings);

  const preferences = usePreferencesStore((s) => s.preferences);
  const resolvedTheme = usePreferencesStore((s) => s.resolvedTheme);

  const pluginSections: ResolvedSection[] = plugins.flatMap((plugin) =>
    (plugin.settingsSections ?? []).map((sec) => ({
      id: sec.id,
      label: sec.label,
      description: sec.description ?? '',
      group: sec.group ?? 'system',
      icon: sec.icon ?? <Shield className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />,
      render: sec.render,
    }))
  );

  const allSections = [...BUILTIN_SECTIONS, ...pluginSections];
  const active =
    allSections.find((sec) => sec.id === activeSettingsSection) ?? allSections[0]!;

  return (
    <Dialog.Root open={settingsOpen} onOpenChange={(open) => !open && closeSettings()}>
      <Dialog.Portal container={portalContainer ?? undefined}>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-slate-950/45 backdrop-blur-[1px]" />
        <Dialog.Content
          data-testid="settings-dialog"
          data-zen-theme={resolvedTheme}
          data-zen-density={preferences.density}
          data-zen-font-size={preferences.fontSize}
          className="zen-workbench-root fixed left-1/2 top-1/2 z-50 flex h-[min(82vh,720px)] w-[min(94vw,920px)] -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-xl border border-slate-200 bg-white text-slate-900 shadow-2xl focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
        >
          <nav
            aria-label="Settings navigation"
            className="flex w-52 shrink-0 flex-col border-r border-slate-200 bg-slate-50 p-3 dark:border-slate-700 dark:bg-slate-950/70"
          >
            <div className="mb-3 px-2">
              <Dialog.Title className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Settings
              </Dialog.Title>
              <Dialog.Description className="text-[11px] text-slate-500 dark:text-slate-400">
                Web & Desktop
              </Dialog.Description>
            </div>
            <div className="flex-1 space-y-4 overflow-y-auto">
              {GROUPS.map((group) => {
                const items = allSections.filter((sec) => sec.group === group.id);
                if (items.length === 0) return null;
                return (
                  <div key={group.id} className="space-y-1">
                    <div className="px-2 text-[10px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500">
                      {group.label}
                    </div>
                    {items.map((item) => {
                      const isActive = active.id === item.id;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          data-testid={`settings-nav-${item.id}`}
                          aria-current={isActive ? 'page' : undefined}
                          onClick={() => setActiveSettingsSection(item.id)}
                          className={`flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs font-medium transition ${
                            isActive
                              ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                              : 'text-slate-700 hover:bg-slate-200/70 dark:text-slate-300 dark:hover:bg-slate-800'
                          }`}
                        >
                          {item.icon}
                          <span className="truncate">{item.label}</span>
                        </button>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          </nav>

          <div className="flex min-w-0 flex-1 flex-col">
            <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-5 py-3.5 dark:border-slate-700">
              <div className="min-w-0">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  {active.label}
                </h2>
                {active.description && (
                  <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                    {active.description}
                  </p>
                )}
              </div>
              <Dialog.Close asChild>
                <button
                  type="button"
                  aria-label="Close Settings"
                  className="rounded-md p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-800 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
                >
                  <X className="h-4 w-4" />
                </button>
              </Dialog.Close>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
              {active.render({ close: closeSettings })}
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
