import type { ReactNode } from 'react';

export interface WorkbenchPluginNavItem {
  id: string;
  label: string;
  icon?: ReactNode;
  onSelect: () => void;
}

export interface WorkbenchPluginInspectorTab {
  id: string;
  label: string;
  render: (ctx: { sessionId: string | null }) => ReactNode;
}

export interface WorkbenchHostContextChip {
  id: string;
  label: string;
  value?: string;
}

export type WorkbenchPluginSettingsGroup = 'general' | 'capabilities' | 'system';

export interface WorkbenchPluginSettingsSection {
  id: string;
  label: string;
  description?: string;
  group?: WorkbenchPluginSettingsGroup;
  icon?: ReactNode;
  render: (ctx: { close: () => void }) => ReactNode;
}

export interface WorkbenchHostPlugin {
  id: string;
  label: string;
  navItems?: WorkbenchPluginNavItem[];
  inspectorTabs?: WorkbenchPluginInspectorTab[];
  settingsSections?: WorkbenchPluginSettingsSection[];
  headerActions?: () => ReactNode;
  messageFooterSlots?: (ctx: { turnId?: string | null; role?: string }) => ReactNode;
  externalScope?: string;
  hostContextChips?: WorkbenchHostContextChip[];
}
