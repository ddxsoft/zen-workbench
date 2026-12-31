import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WorkspaceReadyPayload } from '../src/desktop/bridge.js';
import { createDesktopWorkspacePlugin } from '../src/desktop/workspacePlugin.js';

afterEach(cleanup);

function setup(external = false) {
  const mode = external ? 'attached_external' : 'managed';
  const current = {
    instance_id: 'ws_alpha', label: 'Alpha', path: '/work/alpha',
    last_opened_at: '2026-12-30', mode,
  } as const;
  const workspace: WorkspaceReadyPayload = {
    ...current,
    workspace_id: 'alpha',
    recent_workspaces: [
      current,
      { instance_id: 'ws_beta', label: 'Beta', path: '/work/beta', last_opened_at: '2026-12-29', mode: 'stopped' },
    ],
    sidecar_summary: { managed_count: 1, external_count: external ? 1 : 0, max_managed: 2 },
  };
  const actions = {
    onOpenFolder: vi.fn(), onRestartWorkspace: vi.fn(),
    onRemoveRecent: vi.fn(async (_id: string) => {}),
  };
  const plugin = createDesktopWorkspacePlugin({ workspace, ...actions });
  expect(plugin.id).toBe('zen-desktop-workspace');
  expect(plugin.headerActions).toBeTypeOf('function');
  render(<>{plugin.headerActions!()}</>);
  return {
    ...actions,
    toggle: screen.getByRole('button', { name: /Workspace controls/i }),
  };
}

describe('native workspace header', () => {
  it('exposes folder opening, engine counts and the managed restart action', () => {
    const { onOpenFolder, onRestartWorkspace, toggle } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Open Workspace Folder' }));
    expect(onOpenFolder).toHaveBeenCalledOnce();
    expect(toggle).toHaveTextContent('Managed');
    expect(toggle).toHaveTextContent('1/2');
    expect(toggle.title).toContain('/work/alpha');
    fireEvent.click(toggle);
    fireEvent.click(screen.getByRole('button', { name: 'Restart Engine' }));
    expect(onRestartWorkspace).toHaveBeenCalledOnce();
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
  });

  it('offers reconnect only for an externally owned engine', () => {
    const { onRestartWorkspace, toggle } = setup(true);
    expect(toggle).toHaveTextContent('External');
    fireEvent.click(toggle);
    expect(screen.queryByRole('button', { name: 'Restart Engine' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }));
    expect(onRestartWorkspace).toHaveBeenCalledOnce();
  });

  it('only removes inactive entries and leaves a busy workspace available for retry', async () => {
    const { onRemoveRecent, toggle } = setup();
    const message = 'Workspace is busy. Retry removal when idle.';
    onRemoveRecent.mockRejectedValueOnce({ code: 'desktop.busy', message, retryable: true });
    fireEvent.click(toggle);
    expect(screen.queryByRole('button', { name: /Remove Alpha/ })).toBeNull();
    const remove = screen.getByRole('button', { name: /Remove Beta/ });
    fireEvent.click(remove);
    expect(remove).toBeDisabled();
    fireEvent.click(remove);
    expect(onRemoveRecent).toHaveBeenCalledTimes(1);
    expect(onRemoveRecent).toHaveBeenCalledWith('ws_beta');
    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(remove).toBeEnabled();
    fireEvent.click(remove);
    await waitFor(() => expect(remove).toBeEnabled());
    expect(onRemoveRecent).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('dismisses the controls with Escape or an outside press', () => {
    const { toggle } = setup();
    fireEvent.click(toggle);
    const restart = screen.getByRole('button', { name: /Restart/ });
    restart.focus();
    fireEvent.keyDown(restart, { key: 'Escape' });
    expect(toggle).toHaveFocus();
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(toggle);
    fireEvent.pointerDown(document.body);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
  });

  it('provides a Desktop & Workspace settings section wired to host actions', async () => {
    const workspace: WorkspaceReadyPayload = {
      instance_id: 'ws_alpha',
      workspace_id: 'alpha',
      label: 'Alpha',
      path: '/work/alpha',
      mode: 'managed',
      recent_workspaces: [
        { instance_id: 'ws_alpha', label: 'Alpha', path: '/work/alpha', last_opened_at: '2026-12-30', mode: 'managed' },
        { instance_id: 'ws_beta', label: 'Beta', path: '/work/beta', last_opened_at: '2026-12-29', mode: 'stopped' },
      ],
      sidecar_summary: { managed_count: 1, external_count: 0, max_managed: 2 },
    };
    const onOpenFolder = vi.fn();
    const onRestartWorkspace = vi.fn();
    const onRemoveRecent = vi.fn(async (_id: string) => {});
    const close = vi.fn();
    const plugin = createDesktopWorkspacePlugin({
      workspace,
      onOpenFolder,
      onRestartWorkspace,
      onRemoveRecent,
    });
    const section = plugin.settingsSections?.find((s) => s.id === 'desktop-workspace');
    expect(section).toBeDefined();
    render(<>{section!.render({ close })}</>);

    expect(screen.getByTestId('settings-section-desktop-workspace')).toHaveTextContent('/work/alpha');
    fireEvent.click(screen.getByRole('button', { name: 'Open Workspace Folder' }));
    expect(close).toHaveBeenCalledTimes(1);
    expect(onOpenFolder).toHaveBeenCalledOnce();

    fireEvent.click(screen.getByRole('button', { name: 'Restart Engine' }));
    expect(close).toHaveBeenCalledTimes(2);
    expect(onRestartWorkspace).toHaveBeenCalledOnce();

    fireEvent.click(screen.getByRole('button', { name: /Remove Beta/ }));
    await waitFor(() => expect(onRemoveRecent).toHaveBeenCalledWith('ws_beta'));
  });
});
