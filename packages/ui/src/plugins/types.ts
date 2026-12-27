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

export interface WorkbenchHostPlugin {
  id: string;
  label: string;
  navItems?: WorkbenchPluginNavItem[];
  inspectorTabs?: WorkbenchPluginInspectorTab[];
  headerActions?: () => ReactNode;
  messageFooterSlots?: (ctx: { turnId?: string | null; role?: string }) => ReactNode;
  externalScope?: string;
  hostContextChips?: WorkbenchHostContextChip[];
}
