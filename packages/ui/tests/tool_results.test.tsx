import { afterEach, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ChatTimeline } from '../src/features/chat/ChatTimeline.js';
import { useWorkbenchStore } from '../src/store/workbenchStore.js';

afterEach(() => {
  cleanup();
  useWorkbenchStore.setState(useWorkbenchStore.getInitialState());
});

function renderTool(payload: Record<string, unknown>) {
  useWorkbenchStore.setState({
    streamState: {
      ...useWorkbenchStore.getInitialState().streamState,
      events: [{
        schema_version: 'zen.workbench.events/v1', event_type: 'ToolCallCompleted',
        session_id: 's1', sequence_no: 8, recorded_at: '2027-01-01T00:00:00Z', payload,
      }],
    },
  });
  return render(<ChatTimeline />);
}

it('separates a failed search from the assistant message without exposing the error payload', () => {
  useWorkbenchStore.setState({
    transcript: [
      { role: 'tool', text: JSON.stringify({
        state: 'failed', error: 'web.approval_changed', reason_code: 'web.approval_changed',
        message: 'private provider detail', dispatched: false, retryable: false,
        usage: { budget_charged_credits: 0 },
      }) },
      { role: 'assistant', text: '**Try again**' },
    ],
  });
  const { container } = render(<ChatTimeline />);
  const card = screen.getByRole('group', { name: 'Web search' });
  expect(card.textContent).toMatch(/approval.*changed.*new search/i);
  expect(card.textContent).not.toContain('Deny');
  expect(card.textContent).toMatch(/search was not sent/i);
  expect(container.textContent).not.toMatch(/private provider detail|budget_charged|reason_code|web\.approval_changed/);
  expect(container.querySelectorAll('.zen-markdown')).toHaveLength(1);
  expect(screen.getByText('Try again').tagName).toBe('STRONG');
});

it('reads live failure evidence even when the projected output is truncated', () => {
  const { container } = renderTool({
    tool_name: 'native.web.search', output_projection_json: '{"truncated":',
    output_json: '{"message":"private body"}', outcome: 'failed',
    retrieval_evidence: { state: 'failed', reason_code: 'web.approval_expired', dispatched: false },
  });
  expect(screen.getByRole('group', { name: 'Web search' }).textContent).toMatch(/approval.*expired/i);
  expect(container.textContent).toMatch(/search was not sent/i);
  expect(container.textContent).not.toMatch(/private body|truncated|web\.approval_expired/);
  expect(screen.queryByRole('button')).toBeNull();
});

it('uses a generic error for unknown failures without leaking provider or request data', () => {
  const { container } = renderTool({
    tool_name: 'native.web.search', outcome: 'failed', arguments_json: 'private request',
    output_json: JSON.stringify({ state: 'failed', error: 'private detail', dispatched: true }),
  });
  expect(screen.getByRole('group', { name: 'Web search' }).textContent).toMatch(/failed/i);
  expect(container.textContent).not.toMatch(/private|not sent/i);
  expect(screen.queryByRole('button')).toBeNull();
});

it('exposes only search result fields as untrusted text with safe source links on demand', () => {
  useWorkbenchStore.setState({
    transcript: [{ role: 'tool', content: JSON.stringify({
      state: 'ready', returned_count: 3, token: 'private token',
      results: [
        { title: 'Example', url: 'https://example.org/source', content: 'Search excerpt' },
        { title: '<img src=x>', url: 'javascript:alert(1)', content: '[open](https://example.org)' },
        { title: 'Hidden credentials', url: 'https://name:private@example.org', content: null },
      ],
    }) }],
  });
  const { container } = render(<ChatTimeline />);
  const toggle = screen.getByRole('button', { name: /3 results/i });
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  expect(container.textContent).not.toContain('Search excerpt');
  fireEvent.click(toggle);
  const results = container.querySelector('[data-content-trust="untrusted_external_tool_output"]');
  expect(results?.textContent).toContain('Search excerpt');
  expect(results?.textContent).toContain('[open](https://example.org)');
  expect(container.querySelector('img')).toBeNull();
  expect(screen.getAllByRole('link')).toHaveLength(1);
  const source = screen.getByRole('link', { name: 'Example' });
  expect(source.getAttribute('href')).toBe('https://example.org/source');
  expect(source.getAttribute('rel')).toContain('noreferrer');
  expect(container.textContent).not.toMatch(/private|returned_count/);
});

it('prefers the projected output and handles empty results without showing internal metadata', () => {
  const { container } = renderTool({
    tool_name: 'native.web.search', outcome: 'completed',
    output_projection_json: JSON.stringify({ state: 'ready', results: [], returned_count: 0 }),
    output_json: JSON.stringify({ state: 'ready', results: [{ title: 'private detail' }] }),
  });
  expect(screen.getByRole('group', { name: 'Web search' }).textContent).toMatch(/no results/i);
  expect(container.textContent).not.toMatch(/private|output_json/);
});

it.each(['<script>alert(1)</script> [open](https://example.org)', '{invalid', 'null'])(
  'treats arbitrary tool output as inert text even after expansion (%s)', (text) => {
    useWorkbenchStore.setState({ transcript: [{ role: 'tool', text }] });
    const { container } = render(<ChatTimeline />);
    expect(container.textContent).not.toContain(text);
    fireEvent.click(screen.getByRole('button', { name: /tool output/i }));
    expect(container.querySelector('[data-content-trust]')?.textContent).toContain(text);
    expect(container.querySelector('script, img, a, .zen-markdown')).toBeNull();
  }
);

it('replaces a running tool card on completion and keeps one copy during a snapshot refresh', () => {
  const payload = { tool_name: 'native.web.search', tool_call_id: 'call-1' };
  const start = {
    schema_version: 'zen.workbench.events/v1', session_id: 's1', sequence_no: 6,
    recorded_at: '2027-01-01T00:00:00Z', event_type: 'ToolCallStarted', payload,
  } as const;
  const text = JSON.stringify({ state: 'ready', results: [{ title: 'Article' }], returned_count: 1 });
  const end = {
    ...start, sequence_no: 8, event_type: 'ToolCallCompleted', payload: { ...payload, output_json: text },
  };
  const base = useWorkbenchStore.getInitialState().streamState;
  useWorkbenchStore.setState({ streamState: { ...base, events: [start] } });
  render(<ChatTimeline />);
  expect(screen.getByRole('group').textContent).toContain('Running');
  act(() => useWorkbenchStore.setState({ streamState: { ...base, events: [start, end] } }));
  expect(screen.getByRole('group').textContent).toContain('1 result');
  act(() => useWorkbenchStore.setState({ transcript: [{ role: 'tool', sequence_no: 8, text }] }));
  expect(screen.getByRole('group').textContent).toContain('1 result');
});

function projection(selected_prefix: string, truncated = false, redaction_status = 'none') {
  return JSON.stringify({
    summary_kind: 'tool_event_output_projection', selected_prefix, truncated, redaction_status, original_bytes: 458,
  });
}

it('reads a complete projected search and prefers excerpt over legacy content', () => {
  const { container } = renderTool({
    tool_name: 'native.web.search',
    output_projection_json: projection(JSON.stringify({
      state: 'ready', results: [{ title: 'Source', excerpt: 'Real excerpt', content: 'legacy text' }],
    })),
    output_json: JSON.stringify({ state: 'ready', results: [{ title: 'private output' }] }),
  });
  fireEvent.click(screen.getByRole('button', { name: /1 result/i }));
  expect(container.textContent).toContain('Real excerpt');
  expect(container.textContent).not.toMatch(/legacy text|private output|selected_prefix/);
});

it('preserves partial search results when a saved degraded search has no tool name', () => {
  useWorkbenchStore.setState({
    transcript: [{ role: 'tool', text: JSON.stringify({
      state: 'degraded', returned_count: 2, results: [
        { title: 'First source', excerpt: 'First excerpt' },
        { title: 'Second source', excerpt: null, content: 'Legacy excerpt' },
      ],
    }) }],
  });
  const { container } = render(<ChatTimeline />);
  expect(screen.getByRole('group', { name: 'Web search' }).textContent).toMatch(/partial/i);
  fireEvent.click(screen.getByRole('button', { name: /2 results/i }));
  expect(container.textContent).toContain('First excerpt');
  expect(container.textContent).toContain('Legacy excerpt');
  expect(container.textContent).not.toMatch(/returned_count/);
});

it('reports a truncated preview without trying to render the partial JSON or the original', () => {
  const { container } = renderTool({
    tool_name: 'native.web.search',
    output_projection_json: projection('{"state":"ready","results":[{"title":"private prefix', true),
    output_json: JSON.stringify({ state: 'ready', results: [{ title: 'private output' }] }),
    retrieval_evidence: { state: 'ready', dispatched: true },
  });
  expect(screen.getByRole('group').textContent).toMatch(/completed.*preview truncated/i);
  expect(container.textContent).not.toMatch(/private|selected_prefix|original_bytes/);
  expect(screen.queryByRole('button')).toBeNull();
});

it.each(['native.web.search', 'other.tool'])('never shows redacted projections or raw data for %s', (tool_name) => {
  const raw = JSON.stringify({ state: 'ready', results: [{ title: 'private output' }] });
  const { container } = renderTool({
    tool_name, output_json: raw, output_projection_json: projection(raw, false, 'redacted'),
  });
  expect(screen.getByRole('group').textContent).toMatch(/preview redacted/i);
  expect(container.textContent).not.toMatch(/private|selected_prefix/);
  expect(screen.queryByRole('button')).toBeNull();
});

it('reads the reason from a complete projection when retrieval evidence is missing', () => {
  const { container } = renderTool({
    tool_name: 'native.web.search',
    output_projection_json: projection(JSON.stringify({
      state: 'failed', reason_code: 'web.approval_expired', message: 'private provider data', dispatched: false,
    })),
    output_json: 'private output',
  });
  expect(screen.getByRole('group').textContent).toMatch(/approval.*expired/i);
  expect(container.textContent).not.toContain('private');
});

it('does not show malformed projection fragments in a generic tool card', () => {
  const { container } = renderTool({
    tool_name: 'other.tool', output_projection_json: '{"selected_prefix":"private fragment',
    output_json: 'private output',
  });
  expect(screen.getByRole('group').textContent).toMatch(/no preview available/i);
  expect(container.textContent).not.toMatch(/private/);
  expect(screen.queryByRole('button')).toBeNull();
});

it('renders complete generic projections as plain text without the projection wrapper', () => {
  const { container } = renderTool({
    tool_name: 'other.tool', output_projection_json: projection('A <b>literal</b> value'),
    output_json: 'private output',
  });
  fireEvent.click(screen.getByRole('button'));
  expect(container.textContent).toContain('A <b>literal</b> value');
  expect(container.textContent).not.toMatch(/private|selected_prefix|summary_kind/);
  expect(container.querySelector('b')).toBeNull();
});

it.each(['truncated', 'stdout_truncated', 'stderr_truncated'])(
  'summarizes saved successful tools with %s instead of expanding metadata', (flag) => {
    useWorkbenchStore.setState({ transcript: [{ role: 'tool', text: JSON.stringify({
      outcome: 'SUCCEEDED', contract_kind: 'tool_succeeded',
      truncated: false, stdout_truncated: false, stderr_truncated: false, [flag]: true,
    }) }] });
    render(<ChatTimeline />);
    expect(screen.getByRole('group').textContent).toContain('Completed · Preview truncated');
    expect(screen.queryByRole('button')).toBeNull();
  }
);

it('replaces the matching running card with a safe failure even without an outcome field', () => {
  const payload = { tool_name: 'native.web.search', tool_call_id: 'search-1' };
  const start = {
    schema_version: 'zen.workbench.events/v1', session_id: 's1', sequence_no: 3,
    recorded_at: '2027-01-01T00:00:00Z', event_type: 'ToolCallStarted', payload,
  } as const;
  const failed = {
    ...start, sequence_no: 4, event_type: 'ToolCallFailed',
    payload: { ...payload, message: 'private error', output_json: 'private output' },
  };
  const base = useWorkbenchStore.getInitialState().streamState;
  useWorkbenchStore.setState({ streamState: { ...base, events: [start] } });
  const { container } = render(<ChatTimeline />);
  expect(screen.getByRole('group').textContent).toContain('Running');
  act(() => useWorkbenchStore.setState({ streamState: { ...base, events: [start, failed] } }));
  expect(screen.getByRole('group').textContent).toContain('Search failed.');
  expect(container.textContent).not.toMatch(/private|Running|Completed/);
  expect(screen.queryByRole('button')).toBeNull();
});
