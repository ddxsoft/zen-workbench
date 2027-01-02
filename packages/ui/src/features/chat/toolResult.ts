import { webApprovalMessage } from '../approvals/approvalPolicy.js';

type Fields = Record<string, unknown>;

function isObject(value: unknown): value is Fields {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function readOutput(raw: string): Fields {
  try {
    const value: unknown = JSON.parse(raw);
    if (isObject(value)) return value;
  } catch {
    // Plain text and truncated projections are valid tool output.
  }
  return {};
}

// A projection is authoritative. Never fall back to raw data when its preview
// is partial, malformed or withheld.
function toolOutput(payload: Fields): { text: string; output: Fields; notice?: string } {
  const raw = payload.output_projection_json ?? payload.output_json ?? payload.text ?? payload.content;
  const text = typeof raw === 'string' ? raw : '';
  const output = readOutput(text);
  const wrapped = output.summary_kind === 'tool_event_output_projection';
  if ((payload.redaction_status != null && payload.redaction_status !== 'none') ||
      ((wrapped || output.redaction_status != null) && output.redaction_status !== 'none')) {
    return { text: '', output: {}, notice: 'Preview redacted' };
  }
  if (output.truncated === true && (wrapped || payload.output_projection_json != null)) {
    return { text: '', output: {}, notice: 'Preview truncated' };
  }
  if (!wrapped) {
    // Older projections carried a plain result object. Unknown wrappers or
    // incomplete JSON must not become expandable text.
    if (payload.output_projection_json != null &&
        (!Object.keys(output).length || 'summary_kind' in output || 'selected_prefix' in output)) {
      return { text: '', output: {}, notice: 'No preview available' };
    }
    return { text, output };
  }
  if (output.truncated !== false || typeof output.selected_prefix !== 'string') {
    return { text: '', output: {}, notice: 'No preview available' };
  }
  return { text: output.selected_prefix, output: readOutput(output.selected_prefix) };
}

export function summarizeTool(title: string, status: string | undefined, payload: Fields) {
  const { text, output, notice } = toolOutput(payload);
  const evidence = isObject(payload.retrieval_evidence) ? payload.retrieval_evidence : {};
  const reason = evidence.reason_code ?? output.reason_code ?? output.error;
  const approval = webApprovalMessage(reason);
  const partial = output.state === 'degraded' || evidence.state === 'degraded';
  const search = title === 'native.web.search' || (typeof reason === 'string' && reason.startsWith('web.')) ||
    (title === 'Tool output' && (output.state === 'ready' || partial) && Array.isArray(output.results) &&
      (typeof output.returned_count === 'number' || output.results.some(
        (item) => isObject(item) && (typeof item.url === 'string' || typeof item.excerpt === 'string')
      )));
  const label = search ? 'Web search' : title;
  if (status === 'ToolCallStarted') return { label, summary: 'Running' };

  const failed = status === 'ToolCallFailed' || [payload.outcome, output.state, evidence.state].some(
    (value) => typeof value === 'string' && /^(failed|failure|error)$/i.test(value)
  );
  if (approval || failed || (output.error && !(search && partial && Array.isArray(output.results)))) {
    const notSent = search && (evidence.dispatched ?? output.dispatched) === false;
    const message = approval ?? (search ? 'Search failed.' : 'Tool call failed.');
    return { label, failed: true, summary: (notSent ? 'The search was not sent. ' : '') + message };
  }

  // Saved transcripts may contain only a success receipt, with no output to expand.
  if (payload.role === 'tool' && output.contract_kind === 'tool_succeeded' && output.outcome === 'SUCCEEDED' &&
      [output.truncated, output.stdout_truncated, output.stderr_truncated].includes(true)) {
    return { label, summary: 'Completed · Preview truncated' };
  }

  if (notice) {
    const outcome = partial ? 'Partial results' : evidence.state === 'ready' ? 'Completed' : '';
    return { label, summary: outcome ? `${outcome} · ${notice}` : notice };
  }

  if (search) {
    if (!Array.isArray(output.results)) return { label, summary: 'No preview available' };
    const results = output.results.filter(isObject);
    const count = results.length;
    const summary = count ? `${count} result${count === 1 ? '' : 's'}` : 'No results';
    return { label, results, summary: partial ? `${summary} (partial)` : summary };
  }

  return { label, text, summary: 'Completed' };
}
