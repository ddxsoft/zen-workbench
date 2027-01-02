import type { ApprovalCard, ApprovalScopeValue } from '@zen-agent/workbench-sdk';

export function webApprovalMessage(code: unknown, pending = false): string | undefined {
  const guidance = pending
    ? 'If this request is still pending, select Deny. Then start a new search.'
    : 'Start a new search.';
  switch (code) {
    case 'web.approval_changed': return `The web search approval changed. ${guidance}`;
    case 'web.approval_expired': return `The web search approval expired. ${guidance}`;
    default: return undefined;
  }
}

const WRITE_ONLY_ONCE_RISKS = new Set([
  'workspace_write',
  'opaque_shell',
  'write_workspace',
  'mcp_write',
  'write_external',
  'vcs_mutation',
  'external_mutation',
]);

export function isWriteOnlyOnceApproval(card: ApprovalCard): boolean {
  const risks = card.risks ?? [];
  if (risks.some((r) => WRITE_ONLY_ONCE_RISKS.has(r))) {
    return true;
  }
  if (card.classification && WRITE_ONLY_ONCE_RISKS.has(card.classification)) {
    return true;
  }
  if (card.mcp_risk_class && WRITE_ONLY_ONCE_RISKS.has(card.mcp_risk_class)) {
    return true;
  }
  if (card.mutation_scope || card.mcp_network_scope) {
    return true;
  }
  return false;
}

export function computeEffectiveApprovalScopes(card: ApprovalCard): ApprovalScopeValue[] {
  if (isWriteOnlyOnceApproval(card)) {
    return ['once'];
  }
  const scopes = (card.allowed_scopes ?? []).filter(
    (s): s is ApprovalScopeValue => s === 'once' || s === 'session' || s === 'exact_rule'
  );
  return scopes.length > 0 ? scopes : ['once'];
}
