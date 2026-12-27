import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import { STOP_DIRECTIVE_CATEGORIES, type ApprovalCard } from '@zen-agent/workbench-sdk';
import { computeEffectiveApprovalScopes, isWriteOnlyOnceApproval } from '../src/features/approvals/approvalPolicy.js';
import { StopDirectiveBanner } from '../src/features/approvals/StopDirectiveBanner.js';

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
