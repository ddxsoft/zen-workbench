import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DesktopLoadingView } from '../src/desktop/DesktopLoadingView.js';
import { DesktopErrorView } from '../src/desktop/DesktopErrorView.js';
import type { DesktopErrorPayload, RecentWorkspaceDto } from '../src/desktop/bridge.js';

afterEach(cleanup);

function expectNoUnlock() {
  expect(document.querySelector('input[type="password"]')).toBeNull();
  expect(document.body).not.toHaveTextContent(/bootstrap[_ ]token|unlock workbench/i);
}

const recent: RecentWorkspaceDto[] = [
  { instance_id: 'ws_a', label: 'Alpha', path: '/a', mode: 'stopped', last_opened_at: '2026-12-30' },
  { instance_id: 'ws_b', label: 'Beta', path: '/b', mode: 'managed', last_opened_at: '2026-12-29' },
];

function showError(error: DesktopErrorPayload) {
  const actions = { onRetry: vi.fn(), onOpenFolder: vi.fn(), onSelectWorkspace: vi.fn() };
  render(
    <DesktopErrorView {...actions} error={error} workspace={recent[0]} recentWorkspaces={recent} />
  );
  return actions;
}

describe('desktop launch and recovery', () => {
  it('shows progress and workspace context during boot and switches', () => {
    const { rerender } = render(<DesktopLoadingView />);
    expect(screen.getByTestId('desktop-loading-view')).toHaveTextContent('Starting Zen Workbench…');
    expect(screen.getByRole('status')).toBeInTheDocument();
    expectNoUnlock();
    rerender(<DesktopLoadingView label="Alpha" path="/projects/alpha" />);
    expect(screen.getByRole('status')).toHaveTextContent('Switching to Alpha…');
    expect(screen.getByText('/projects/alpha')).toBeInTheDocument();
    expectNoUnlock();
  });

  it('explains personal mode without offering a policy bypass', () => {
    const actions = showError({
      code: 'desktop.team_enforced', message: 'Team profile', retryable: false,
    });
    const card = screen.getByTestId('desktop-error-view');
    expect(card).toHaveTextContent('Fail-Closed Policy');
    expect(card).toHaveTextContent('auth.mode = local_dev_single_user');
    expect(card).toHaveTextContent('Feishu');
    expect(card).toHaveTextContent('desktop.team_enforced');
    expect(screen.queryByRole('button', { name: /Retry|Restart/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Alpha/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Open Another Folder/ }));
    fireEvent.click(screen.getByRole('button', { name: /Beta/ }));
    expect(actions.onOpenFolder).toHaveBeenCalledTimes(1);
    expect(actions.onSelectWorkspace).toHaveBeenCalledWith('ws_b');
    expectNoUnlock();
  });

  it.each([
    ['invalid_service_config', 'service.json'],
    ['local_workbench_disabled', 'local_workbench.enabled'],
    ['non_loopback_config', '127.0.0.1'],
    ['discovery_invalid', 'workbench.json'],
    ['discovery_oversized', '16 KiB'],
    ['sidecar_missing', 'Reinstall'],
  ])('explains how to resolve %s', (code, guidance) => {
    showError({ code: 'desktop.' + code, message: 'Cannot open workspace', retryable: false });
    expect(screen.getByTestId('desktop-error-view')).toHaveTextContent(guidance);
    expect(screen.getByRole('heading', { level: 1 })).toBeInTheDocument();
    expect(screen.queryByText(/Diagnostics/)).toBeNull();
    expectNoUnlock();
  });

  it.each(['sidecar_exited', 'sidecar_start_timeout', 'unauthenticated'])(
    'offers recovery and keeps diagnostics collapsed and redacted for %s', (code) => {
      const secret = 'aB'.repeat(32);
      const actions = showError({
        code: 'desktop.' + code, message: 'exit 1', retryable: true,
        details: 'stderr: Bearer hidden-value ' + secret,
      });
      const card = screen.getByTestId('desktop-error-view');
      expect(card).toHaveTextContent('Engine Recovery');
      expect(card).toHaveTextContent('exit 1');
      expect(card.innerHTML).not.toContain(secret);
      expect(card.innerHTML).not.toContain('hidden-value');
      const details = screen.getByText('Diagnostics').closest('details');
      expect(details).not.toHaveAttribute('open');
      fireEvent.click(screen.getByText('Diagnostics'));
      expect(details).toHaveAttribute('open');
      expect(details).toHaveTextContent('[REDACTED]');
      fireEvent.click(screen.getByRole('button', { name: /Retry|Restart Engine/ }));
      expect(actions.onRetry).toHaveBeenCalledOnce();
      expectNoUnlock();
    }
  );
});
