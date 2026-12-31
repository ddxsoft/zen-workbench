import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  WorkbenchClient,
  type WorkbenchRequestInit,
} from '@zen-agent/workbench-sdk';
import { ZenCopilotPanel } from '../src/shell/ZenCopilotPanel.js';
import { ZenWorkbenchApp } from '../src/shell/ZenWorkbenchApp.js';
import { DEFAULT_PREFERENCES, usePreferencesStore } from '../src/store/preferencesStore.js';
import { useWorkbenchStore } from '../src/store/workbenchStore.js';

const CREDS = { baseUrl: '/api/workbench/v1', bearerToken: 'test-token' };

function createMockClient() {
  const calls: Array<{ method: string; path: string; body?: unknown }> = [];
  const state = {
    activeProfile: 'primary',
    activeModel: 'gpt-4.1',
    remembered: [{ remembered_approval_id: 'rem-1', pattern_key: 'ls:*', decision: 'approve' }],
    catalog: [
      {
        skill_name: 'code-review',
        display_name: 'Code Review',
        description: 'Reviews diffs',
        package_version: '1.2.0',
        stages: ['review'],
        is_attachable: true,
      },
    ],
    servers: [
      {
        server_id: 'github_remote',
        display_name: 'GitHub Remote',
        transport: 'http',
        runtime_state: 'ready',
        read_only: false,
        active_mutation_grant_count: 1,
        descriptor_hint_conflicts: [],
      },
    ],
  };

  const client = new WorkbenchClient({
    kind: 'browser-same-origin',
    supportsCrossPortInstances: false,
    getCredentials: () => CREDS,
    setCredentials: () => {},
    async fetchJson<T>(path: string, init?: WorkbenchRequestInit): Promise<T> {
      const method = init?.method ?? 'GET';
      const route = path.split('?')[0]!;
      calls.push({ method, path, body: init?.body });

      if (route === '/capabilities') {
        return {
          schema_version: 'zen.workbench/v1',
          edition: 'personal',
          workspace_id: 'ws-test',
          listen_address: '127.0.0.1:0',
          max_sse_connections: 4,
          features: {
            fixed_program: true,
            execpolicy: true,
            output_artifacts: true,
            skill_stages: true,
            plan_mode: true,
            sse_events: true,
            shell_async: true,
            mcp_write: false,
            mcp_remote_write: true,
            mcp_controls: true,
            provider_control: true,
            workspace_files: true,
            memories: true,
          },
        } as T;
      }
      if (route === '/provider/status') {
        return {
          schema_version: 'zen.workbench/v1',
          status: {
            provider: 'openai_compatible',
            active_model: state.activeModel,
            active_profile_name: state.activeProfile,
            base_url_redacted: 'https://api.openai.com/v1',
            runtime_implementation: 'openai',
            configured_model_count: 2,
            latest_check_status: 'ok',
          },
        } as T;
      }
      if (route === '/provider/models') {
        return {
          schema_version: 'zen.workbench/v1',
          active_model: state.activeModel,
          models: [
            { model: 'gpt-4.1', display_name: 'GPT-4.1', max_context_units: 128000, supports_tools: true, supports_streaming: true },
            { model: 'gpt-4.1-mini', display_name: 'GPT-4.1 Mini', max_context_units: 128000, supports_tools: true, supports_streaming: true },
          ],
        } as T;
      }
      if (route === '/provider/profiles') {
        return {
          schema_version: 'zen.workbench/v1',
          active_profile_name: state.activeProfile,
          profiles: [
            { profile_name: 'primary', provider: 'openai_compatible', active_model: state.activeModel, model_count: 2 },
            { profile_name: 'backup', provider: 'anthropic', active_model: 'claude-3-7', model_count: 1 },
          ],
        } as T;
      }
      if (route === '/provider/profile' && method === 'PUT') {
        state.activeProfile = (init?.body as { profile_name: string }).profile_name;
        return { schema_version: 'zen.workbench/v1', previous_profile_name: 'primary', status: {} } as T;
      }
      if (route === '/provider/model' && method === 'PUT') {
        state.activeModel = (init?.body as { model: string }).model;
        return { schema_version: 'zen.workbench/v1', previous_model: 'gpt-4.1', status: {} } as T;
      }
      if (route === '/sessions') return { items: [] } as T;
      if (route === '/skills/catalog') return { items: state.catalog } as T;
      if (route === '/memories') return { items: [{ memory_id: 'm1', title: 'Rule', content: 'Be safe', scope: 'WORKSPACE' }] } as T;
      if (route === '/mcp/servers') return { items: state.servers } as T;
      if (route === '/mcp/servers/github_remote/check' && method === 'POST') {
        return {
          server: state.servers[0],
          grants: [],
          check: { runtime_state: 'ready', message: 'MCP OK', reason_code: 'ok', tool_count: 3, active_mutation_grant_count: 0 },
        } as T;
      }
      if (route === '/approvals/remembered') return { items: state.remembered } as T;
      if (route === '/approvals/remembered/rem-1' && method === 'DELETE') {
        state.remembered = [];
        return {} as T;
      }
      if (route === '/ops/execpolicy') return { execpolicy_digest: 'sha256:abc123' } as T;
      if (route === '/programs/runs') return { items: [] } as T;
      throw new Error(`Unhandled mock request: ${method} ${path}`);
    },
    async openEventStream(_path, options) {
      options.onOpen?.();
      await new Promise<void>((resolve) => {
        options.signal.addEventListener('abort', () => resolve(), { once: true });
      });
    },
  });

  return { client, calls };
}

beforeEach(() => {
  window.localStorage.clear();
  delete document.documentElement.dataset.zenTheme;
  usePreferencesStore.setState({
    preferences: { ...DEFAULT_PREFERENCES },
    systemPrefersDark: false,
    resolvedTheme: 'light',
  });
  useWorkbenchStore.setState(useWorkbenchStore.getInitialState());
});

afterEach(() => {
  cleanup();
  useWorkbenchStore.setState(useWorkbenchStore.getInitialState());
});

describe('SettingsDialog & Theme System', () => {
  it('opens via header button and Ctrl+, shortcut, switches themes without writing on initial load, and closes with Escape', async () => {
    const { client } = createMockClient();
    render(<ZenWorkbenchApp client={client} initialCredentials={CREDS} />);
    await screen.findByTestId('open-settings-button');
    expect(window.localStorage.length).toBe(0);

    fireEvent.click(screen.getByTestId('open-settings-button'));
    expect(await screen.findByTestId('settings-dialog')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('theme-option-dark'));
    expect(document.documentElement.dataset.zenTheme).toBe('dark');
    expect(screen.getByTestId('settings-dialog')).toHaveAttribute('data-zen-theme', 'dark');

    fireEvent.keyDown(screen.getByTestId('settings-dialog'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('settings-dialog')).toBeNull());

    fireEvent.keyDown(window, { key: ',', ctrlKey: true });
    expect(await screen.findByTestId('settings-dialog')).toBeInTheDocument();
  });

  it('supports live LLM switching, ZenKB snippet generation, memory jump, skills refresh, MCP check & TOML builder, and approval revoke', async () => {
    const { client, calls } = createMockClient();
    const plugin = {
      id: 'host-test',
      label: 'Host Test',
      settingsSections: [
        {
          id: 'custom-host',
          label: 'Custom Host',
          group: 'system' as const,
          render: () => <div data-testid="custom-host-section">Host Content</div>,
        },
      ],
    };

    render(<ZenWorkbenchApp client={client} initialCredentials={CREDS} plugins={[plugin]} />);
    fireEvent.click(await screen.findByTestId('open-settings-button'));
    await screen.findByTestId('settings-dialog');

    // LLM live switching
    fireEvent.click(screen.getByTestId('settings-nav-llm'));
    fireEvent.change(await screen.findByLabelText('Settings Provider Profile'), { target: { value: 'backup' } });
    await waitFor(() =>
      expect(calls.some((c) => c.method === 'PUT' && c.path === '/provider/profile')).toBe(true)
    );
    fireEvent.change(screen.getByLabelText('Settings Active Model'), { target: { value: 'gpt-4.1-mini' } });
    await waitFor(() =>
      expect(calls.some((c) => c.method === 'PUT' && c.path === '/provider/model')).toBe(true)
    );

    // Web Search gated snippet
    fireEvent.click(screen.getByTestId('settings-nav-web-search'));
    const webSearch = await screen.findByTestId('settings-section-web-search');
    expect(webSearch).toHaveTextContent('web_search_config');
    expect(webSearch).toHaveTextContent('TAVILY_API_KEY');
    expect(screen.getByRole('button', { name: 'Save Web Search Config' })).toBeDisabled();

    // Skills refresh
    fireEvent.click(screen.getByTestId('settings-nav-skills'));
    fireEvent.click(await screen.findByRole('button', { name: 'Refresh Catalog' }));
    await waitFor(() =>
      expect(calls.some((c) => c.path.includes('/skills/catalog?refresh=true'))).toBe(true)
    );

    // MCP check & TOML builder
    fireEvent.click(screen.getByTestId('settings-nav-mcp'));
    const mcp = await screen.findByTestId('settings-section-mcp');
    fireEvent.change(screen.getByLabelText('MCP Server ID'), { target: { value: 'my_docs' } });
    expect(mcp).toHaveTextContent('.zen-agent/mcp/my_docs.toml');
    fireEvent.click(await screen.findByRole('button', { name: 'Check' }));
    await waitFor(() =>
      expect(calls.some((c) => c.method === 'POST' && c.path === '/mcp/servers/github_remote/check')).toBe(true)
    );

    // Security & Ops approval revoke
    fireEvent.click(screen.getByTestId('settings-nav-security'));
    const sec = await screen.findByTestId('settings-section-security');
    expect(sec).toHaveTextContent('sha256:abc123');
    fireEvent.click(await screen.findByRole('button', { name: 'Revoke' }));
    await waitFor(() =>
      expect(calls.some((c) => c.method === 'DELETE' && c.path === '/approvals/remembered/rem-1')).toBe(true)
    );

    // Plugin custom section
    fireEvent.click(screen.getByTestId('settings-nav-custom-host'));
    expect(await screen.findByTestId('custom-host-section')).toHaveTextContent('Host Content');

    // ZenKB snippet + Memory panel jump
    fireEvent.click(screen.getByTestId('settings-nav-zenkb'));
    const zenkb = await screen.findByTestId('settings-section-zenkb');
    fireEvent.change(screen.getByLabelText('ZenKB Base URL'), { target: { value: 'http://127.0.0.1:9090' } });
    fireEvent.change(screen.getByLabelText('ZenKB Collection IDs'), { target: { value: 'eng-docs, specs' } });
    expect(zenkb).toHaveTextContent('http://127.0.0.1:9090');
    expect(zenkb).toHaveTextContent('["eng-docs", "specs"]');
    expect(zenkb).toHaveTextContent('ZENKB_API_KEY');
    expect(screen.getByRole('button', { name: 'Save ZenKB Config' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Open Memory Panel' }));
    await waitFor(() => expect(screen.queryByTestId('settings-dialog')).toBeNull());
    expect(useWorkbenchStore.getState().activeInspectorTab).toBe('memory');
  });

  it('honors submitShortcut preference in TurnComposer including IME safety', async () => {
    const { client, calls } = createMockClient();
    const createSessionSpy = vi.spyOn(client, 'createSession').mockResolvedValue({
      session_id: 's1',
      workspace_id: 'ws-test',
      lifecycle_state: 'ACTIVE',
    } as never);
    vi.spyOn(client, 'getSession').mockResolvedValue({
      session_id: 's1',
      workspace_id: 'ws-test',
      lifecycle_state: 'ACTIVE',
    } as never);
    vi.spyOn(client, 'getSessionTranscript').mockResolvedValue({
      schema_version: 'zen.workbench/v1',
      session_id: 's1',
      latest_sequence_no: 0,
      items: [],
    } as never);
    vi.spyOn(client, 'listSessionApprovals').mockResolvedValue({ items: [] } as never);
    vi.spyOn(client, 'getPendingInteraction').mockResolvedValue({ interaction: null } as never);
    vi.spyOn(client, 'listShellRuns').mockResolvedValue({ active: [], recent_completed: [] } as never);
    vi.spyOn(client, 'listSessionSkills').mockResolvedValue({ revision: 0, active: [], pending: [] } as never);
    const submitSpy = vi.spyOn(client, 'submitTurn').mockResolvedValue({
      schema_version: 'zen.workbench/v1',
      session_id: 's1',
      turn_id: 't1',
      status: 'accepted',
      events_url: '/events',
    });

    render(<ZenWorkbenchApp client={client} initialCredentials={CREDS} />);
    const textarea = await screen.findByPlaceholderText('Send a message to zen-personal...');

    // Switch to mod+enter: plain Enter should NOT submit
    usePreferencesStore.getState().setSubmitShortcut('mod+enter');
    fireEvent.change(textarea, { target: { value: 'hello' } });
    fireEvent.keyDown(textarea, { key: 'Enter' });
    expect(submitSpy).not.toHaveBeenCalled();

    // IME composing Enter should NOT submit even with Ctrl
    fireEvent.keyDown(textarea, { key: 'Enter', ctrlKey: true, isComposing: true });
    expect(submitSpy).not.toHaveBeenCalled();

    // Ctrl+Enter submits
    fireEvent.keyDown(textarea, { key: 'Enter', ctrlKey: true });
    await waitFor(() => expect(submitSpy).toHaveBeenCalledOnce());
    expect(createSessionSpy).toHaveBeenCalledOnce();
    expect(calls.length).toBeGreaterThan(0);
  });

  it('scopes embedded ZenCopilotPanel theme without mutating documentElement', async () => {
    const { client } = createMockClient();
    render(<ZenCopilotPanel client={client} initialCredentials={CREDS} embedded theme="dark" />);
    const panel = await screen.findByTestId('zen-copilot-panel');
    expect(panel).toHaveAttribute('data-zen-theme', 'dark');
    expect(document.documentElement.dataset.zenTheme).toBeUndefined();
  });
});
