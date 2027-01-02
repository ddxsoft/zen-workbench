import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  STOP_DIRECTIVE_CATEGORIES,
  WorkbenchApiError,
  type ApprovalCard,
  type WorkbenchClient,
} from '@zen-agent/workbench-sdk';
import { computeEffectiveApprovalScopes, isWriteOnlyOnceApproval } from '../src/features/approvals/approvalPolicy.js';
import { ApprovalQueue } from '../src/features/approvals/ApprovalQueue.js';
import { StopDirectiveBanner } from '../src/features/approvals/StopDirectiveBanner.js';
import { useWorkbenchStore } from '../src/store/workbenchStore.js';

afterEach(() => {
  cleanup();
  useWorkbenchStore.setState(useWorkbenchStore.getInitialState());
});

function makeCard(overrides: Partial<ApprovalCard>): ApprovalCard {
  return {
    schema_version: 'zen.workbench/v1',
    approval_request_id: 'apr-1',
    session_id: 'sess-1',
    approval_state: 'pending',
    allowed_scopes: ['once', 'session'],
    risks: [],
    updated_at: '2026-12-27T00:00:00Z',
    ...overrides,
  };
}

describe('approvalPolicy Once-only write lock', () => {
  it('locks workspace_write, opaque_shell, and write_workspace approvals strictly to ["once"]', () => {
    for (const risk of [
      'workspace_write',
      'opaque_shell',
      'write_workspace',
      'mcp_write',
      'write_external',
      'vcs_mutation',
      'external_mutation',
    ]) {
      const card = makeCard({ risks: [risk], allowed_scopes: ['once', 'session', 'exact_rule'] });
      expect(isWriteOnlyOnceApproval(card)).toBe(true);
      expect(computeEffectiveApprovalScopes(card)).toEqual(['once']);
    }

    const remoteOriginCard = makeCard({
      risks: [],
      mcp_network_scope: 'https://mcp.example.com',
      mcp_risk_class: 'write_external',
      allowed_scopes: ['once', 'session'],
    });
    expect(isWriteOnlyOnceApproval(remoteOriginCard)).toBe(true);
    expect(computeEffectiveApprovalScopes(remoteOriginCard)).toEqual(['once']);

    const readCard = makeCard({ risks: ['read_only'], allowed_scopes: ['once', 'session'] });
    expect(isWriteOnlyOnceApproval(readCard)).toBe(false);
    expect(computeEffectiveApprovalScopes(readCard)).toEqual(['once', 'session']);
  });
});

describe('StopDirectiveBanner', () => {
  it('renders non-dismissible warning for all 6 canonical stop_directive categories with reason, allowed_next_action, and recovery_of', () => {
    for (const category of STOP_DIRECTIVE_CATEGORIES) {
      const { container, unmount } = render(
        <StopDirectiveBanner
          directive={{
            category,
            reason: `Blocked due to ${category}`,
            allowed_next_action: `Take action for ${category}`,
            recovery_of: 'run-original-99',
          }}
        />
      );
      expect(container.textContent).toContain(category);
      expect(container.textContent).toContain(`Blocked due to ${category}`);
      expect(container.textContent).toContain(`Take action for ${category}`);
      expect(container.textContent).toContain('run-original-99');
      expect(container.querySelector('[aria-label="Dismiss"]')).toBeNull();
      unmount();
    }
  });
});

describe('ApprovalQueue remote MCP mutation cards', () => {
  it('renders mcp_risk_class, raw_tool_name, mcp_network_scope warning, Once-only lock, and 409 revoked-grant notice', async () => {
    const respondApproval = vi
      .fn()
      .mockRejectedValueOnce(
        new WorkbenchApiError(409, 'workbench.conflict', 'grant revoked', false)
      );
    const refreshActiveSession = vi.fn().mockResolvedValue(undefined);
    useWorkbenchStore.setState({
      client: { respondApproval } as unknown as WorkbenchClient,
      refreshActiveSession,
    });

    const remoteCard = makeCard({
      approval_request_id: 'apr-remote-1',
      server_id: 'github_remote',
      raw_tool_name: 'create_issue',
      mcp_risk_class: 'write_external',
      mcp_network_scope: 'https://mcp.github.example',
      allowed_scopes: ['once', 'session'],
      risks: ['external_mutation'],
    });

    render(<ApprovalQueue approvals={[remoteCard]} />);
    expect(screen.getByText('write_external')).toBeTruthy();
    expect(screen.getByText(/tool: create_issue/i)).toBeTruthy();
    expect(screen.getByText(/origin: https:\/\/mcp\.github\.example/i)).toBeTruthy();
    expect(screen.getByText(/cannot be rolled back locally/i)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /session/i })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Approve (once)' }));
    await waitFor(() => {
      expect(respondApproval).toHaveBeenCalledWith('apr-remote-1', {
        decision: 'approve',
        approval_scope: 'once',
        expected_updated_at: remoteCard.updated_at,
      });
      expect(refreshActiveSession).toHaveBeenCalled();
      expect(screen.getByText(/MCP grant was revoked \(409\)/i)).toBeTruthy();
    });
  });
});

describe('web search approval conflicts', () => {
  it.each([
    ['web.approval_changed', /approval.*changed/i],
    ['web.approval_expired', /approval.*expired/i],
  ] as const)('explains %s and refreshes without retrying the decision', async (code, explanation) => {
    const respondApproval = vi.fn().mockRejectedValue(
      new WorkbenchApiError(409, code, 'private error', false)
    );
    const refreshActiveSession = vi.fn().mockResolvedValue(undefined);
    const card = makeCard({});
    useWorkbenchStore.setState({
      client: { respondApproval } as unknown as WorkbenchClient, refreshActiveSession,
      activeSessionId: card.session_id, pendingApprovals: [card],
    });
    render(<ApprovalQueue approvals={[card]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Approve (once)' }));
    const notice = await screen.findByRole('status');
    expect(notice.textContent).toMatch(explanation);
    expect(notice.textContent).toMatch(/still pending.*Deny.*new search/i);
    expect(notice.textContent).not.toMatch(/MCP|private error|refreshed/i);
    expect(refreshActiveSession).toHaveBeenCalledTimes(1);
    expect(respondApproval).toHaveBeenCalledTimes(1);
  });

  it('keeps the explanation available when a refresh removes the last pending card', async () => {
    const card = makeCard({});
    const respondApproval = async () => {
      throw new WorkbenchApiError(409, 'web.approval_expired', 'private error', false);
    };
    useWorkbenchStore.setState({
      client: { respondApproval } as unknown as WorkbenchClient,
      activeSessionId: card.session_id,
      pendingApprovals: [card],
      refreshActiveSession: async () => { useWorkbenchStore.setState({ pendingApprovals: [] }); },
    });
    function Queue() {
      const approvals = useWorkbenchStore((s) => s.pendingApprovals);
      const error = useWorkbenchStore((s) => s.bannerError);
      return <>{error && <span role="alert">{error}</span>}{approvals.length > 0 && <ApprovalQueue approvals={approvals} />}</>;
    }
    render(<Queue />);
    fireEvent.click(screen.getByRole('button', { name: 'Deny' }));
    await waitFor(() => expect(screen.queryByRole('button')).toBeNull());
    const message = screen.getByRole('alert').textContent;
    expect(message).toMatch(/approval.*expired.*new search/i);
    expect(message).not.toContain('Deny');
  });
});
