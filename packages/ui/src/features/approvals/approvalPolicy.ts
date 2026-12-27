import type { ApprovalCard, ApprovalScopeValue } from '@zen-agent/workbench-sdk';

const WRITE_ONLY_ONCE_RISKS = new Set(['workspace_write', 'opaque_shell', 'write_workspace']);

export function isWriteOnlyOnceApproval(card: ApprovalCard): boolean {
  if (card.risks.some((r) => WRITE_ONLY_ONCE_RISKS.has(r))) {
    return true;
  }
  if (card.classification && WRITE_ONLY_ONCE_RISKS.has(card.classification)) {
    return true;
  }
  if (card.mutation_scope) {
    return true;
  }
  return false;
}

export function computeEffectiveApprovalScopes(card: ApprovalCard): ApprovalScopeValue[] {
  if (isWriteOnlyOnceApproval(card)) {
    return ['once'];
  }
  const scopes = card.allowed_scopes.filter(
    (s): s is ApprovalScopeValue => s === 'once' || s === 'session' || s === 'exact_rule'
  );
  return scopes.length > 0 ? scopes : ['once'];
}
