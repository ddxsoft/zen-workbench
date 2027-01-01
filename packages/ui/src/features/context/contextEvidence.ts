import type { ContextDropReason, ContextSource, SessionContext } from '@zen-agent/workbench-sdk';

type Label = readonly [english: string, chinese: string];

export const sources: Record<ContextSource, Label> = {
  protocol: ['Protocol', '协议开销'],
  unattributed: ['Unattributed', '未归类'],
  system: ['System', '系统指令'],
  tool_schema: ['Tool definitions', '工具定义'],
  profile: ['Profile', '配置'],
  skill: ['Skills', '技能'],
  memory: ['Memory', '记忆'],
  knowledge: ['Knowledge', '知识'],
  session_projection: ['Session summary', '会话投影'],
  replay: ['History', '历史回放'],
  current_user: ['Current input', '当前输入'],
  active_tool_chain: ['Active tool chain', '活跃工具链'],
};

export const reasons: Record<ContextDropReason, Label> = {
  low_priority_trimmed: ['Low priority trimmed', '已裁剪低优先级内容'],
  section_cap_exceeded: ['Section limit exceeded', '超出分区上限'],
  'skill.required_context_exceeds_budget': ['Skill exceeds budget', '技能所需上下文超出预算'],
  reactive_compaction: ['Compaction after overflow', '超限后压缩'],
  history_removed: ['History removed', '已移除历史'],
  explicit_unit_cap: ['Unit limit', '单位数上限'],
  explicit_byte_cap: ['Byte limit', '字节数上限'],
  budget_exhausted: ['Budget exhausted', '预算耗尽'],
  lower_priority: ['Lower priority', '优先级较低'],
  lower_relevance: ['Lower relevance', '相关性较低'],
  minimum_allocation_unsatisfied: ['Minimum allocation unmet', '未满足最低分配量'],
  critical_input_exceeds_budget: ['Critical input exceeds budget', '关键输入超出预算'],
  provider_window_missing_fallback: ['Missing provider window', '服务商窗口未知，已回退'],
};

const record = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const count = (v: unknown, min = 0): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= min;

// Transport types alone cannot guarantee safe display of untrusted JSON.
export function isContext(value: unknown): value is SessionContext {
  if (!record(value)) return false;
  const { state, estimated_input_units: estimate, hard_input_limit_units: limit,
    actual_input_tokens: tokens, saved_units: saved, constraint_coverage: coverage,
    source_units: units, drop_reasons: drops } = value;
  return (state === 'available' || state === 'partial' || state === 'unavailable') &&
    (estimate === null || count(estimate)) && (limit === null || count(limit, 1)) &&
    (tokens === null || count(tokens)) && (saved === null || Number.isSafeInteger(saved)) &&
    (coverage === null || (record(coverage) && count(coverage.required) &&
      count(coverage.verified) && coverage.verified <= coverage.required)) &&
    (units === null || (record(units) && Object.entries(units).every(
      ([name, n]) => Object.hasOwn(sources, name) && count(n)
    ))) &&
    Array.isArray(drops) && drops.every((item) => record(item) && typeof item.reason === 'string' &&
      Object.hasOwn(reasons, item.reason) && count(item.count, 1));
}
