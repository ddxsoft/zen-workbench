import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  WorkbenchApiError,
  WorkbenchClient,
  type ProviderProfileSummary,
  type WebSearchConfigView,
  type WorkbenchRequestInit,
  type ZenKbConfigView,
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

  it('lights up live LLM profile CRUD/test and ZenKB config/test/collections when flags are enabled', async () => {
    const calls: Array<{ method: string; path: string; body?: unknown }> = [];
    let upsertConflictOnce = true;
    let zenkbUpdateConflictOnce = true;
    let zenkbRevision = 1;
    let profiles: ProviderProfileSummary[] = [
      {
        profile_name: 'primary',
        provider: 'openai_compatible',
        active_model: 'gpt-4.1',
        default_model: 'gpt-4.1',
        api_format: 'openai_chat',
        base_url_redacted: 'https://api.openai.com/v1',
        api_key_env: 'OPENAI_API_KEY',
        has_secret: false,
        model_count: 1,
        revision: 2,
        latest_check_status: 'ok',
        models: [
          {
            model: 'gpt-4.1',
            display_name: 'GPT-4.1',
            max_context_units: 128000,
            supports_tools: true,
            supports_streaming: true,
          },
        ],
      },
      {
        profile_name: 'backup',
        provider: 'anthropic',
        active_model: 'claude-3-7',
        default_model: 'claude-3-7',
        base_url_redacted: 'https://api.anthropic.com',
        has_secret: true,
        secret_hint: 'sk-...99',
        model_count: 1,
        revision: 4,
        models: [
          {
            model: 'claude-3-7',
            display_name: 'Claude 3.7',
            supports_tools: true,
            supports_streaming: true,
          },
        ],
      },
    ];
    let zenkbConfig: ZenKbConfigView = {
      enabled: false,
      base_url: 'http://127.0.0.1:8080',
      auth_mode: 'bearer_env' as const,
      api_key_env: 'ZENKB_API_KEY',
      has_secret: false,
      secret_hint: null as string | null,
      default_kb_ids: [] as string[],
      retrieval: {
        mode: 'hybrid' as const,
        top_k: 8,
        score_threshold: 0.35,
        timeout_ms: 10000,
        include_citations: true,
      },
      expected_instance_id: null as string | null,
    };

    const colId = '11111111-1111-4111-8111-111111111111';
    const instId = '22222222-2222-4222-8222-222222222222';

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
            workspace_id: 'ws-live',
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
              mcp_remote_write: false,
              mcp_controls: false,
              provider_control: true,
              provider_config_write: true,
              web_search_config: false,
              zenkb_config: true,
              skills_config_write: false,
              mcp_config_write: false,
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
              active_model: 'gpt-4.1',
              active_profile_name: 'primary',
              runtime_implementation: 'openai',
              configured_model_count: 1,
              latest_check_status: 'ok',
            },
          } as T;
        }
        if (route === '/provider/models') {
          return { schema_version: 'zen.workbench/v1', active_model: 'gpt-4.1', models: profiles[0]!.models } as T;
        }
        if (route === '/provider/profiles' && method === 'GET') {
          return { schema_version: 'zen.workbench/v1', active_profile_name: 'primary', profiles } as T;
        }
        if (route === '/provider/profiles/backup' && method === 'PUT') {
          if (upsertConflictOnce) {
            upsertConflictOnce = false;
            throw new WorkbenchApiError(409, 'workbench.conflict', 'stale revision', false);
          }
          const body = init?.body as Record<string, unknown>;
          const updated = {
            ...profiles[1]!,
            revision: 5,
            default_model: body.default_model as string,
            models: body.models as typeof profiles[1]['models'],
            has_secret: true,
            secret_hint: 'sk-...new',
          };
          profiles = [profiles[0]!, updated];
          return {
            schema_version: 'zen.workbench/v1',
            profile: updated,
            status: {
              provider: 'openai_compatible',
              active_model: 'gpt-4.1',
              active_profile_name: 'primary',
              runtime_implementation: 'openai',
              configured_model_count: 1,
            },
            hot_reloaded: true,
          } as T;
        }
        if (route === '/provider/profiles/backup/test' && method === 'POST') {
          return {
            schema_version: 'zen.workbench/v1',
            result: {
              ok: true,
              status: 'ready',
              reason_code: 'ok',
              message: 'Provider reachable',
              checked_at: '2026-12-31T00:00:00Z',
              latency_ms: 42,
              latest_check_status: 'ok',
            },
          } as T;
        }
        if (route === '/provider/profiles/backup' && method === 'DELETE') {
          profiles = profiles.filter((p) => p.profile_name !== 'backup');
          return {
            schema_version: 'zen.workbench/v1',
            deleted_profile_name: 'backup',
            active_profile_name: 'primary',
          } as T;
        }
        if (route === '/config/zenkb' && method === 'GET') {
          return { schema_version: 'zen.workbench/v1', revision: zenkbRevision, config: zenkbConfig } as T;
        }
        if (route === '/config/zenkb' && method === 'PUT') {
          if (zenkbUpdateConflictOnce) {
            zenkbUpdateConflictOnce = false;
            zenkbRevision = 2;
            throw new WorkbenchApiError(409, 'workbench.conflict', 'stale zenkb revision', false);
          }
          const body = init?.body as Record<string, unknown>;
          zenkbRevision = 3;
          zenkbConfig = {
            enabled: body.enabled as boolean,
            base_url: body.base_url as string,
            auth_mode: body.auth_mode as 'bearer_env',
            api_key_env: (body.api_key_env as string | null) ?? null,
            has_secret: false,
            secret_hint: null,
            default_kb_ids: (body.default_kb_ids as string[]) ?? [],
            retrieval: body.retrieval as typeof zenkbConfig.retrieval,
            expected_instance_id: (body.expected_instance_id as string | null) ?? null,
          };
          return {
            schema_version: 'zen.workbench/v1',
            revision: zenkbRevision,
            config: zenkbConfig,
            hot_reloaded: true,
          } as T;
        }
        if (route === '/config/zenkb/test' && method === 'POST') {
          return {
            schema_version: 'zen.workbench/v1',
            result: {
              ok: true,
              status: 'ready',
              reason_code: 'ok',
              message: 'ZenKB reachable',
              service_version: '1.2.0',
              contract_version: 'v1',
              instance_id: instId,
              retrieval_ready: true,
              collection_count: 1,
              latency_ms: 18,
            },
          } as T;
        }
        if (route === '/config/zenkb/collections' && method === 'GET') {
          return {
            schema_version: 'zen.workbench/v1',
            instance_id: instId,
            collections: [{ id: colId, title: 'Engineering Docs', state: 'ready', updated_at: '2026-12-31T00:00:00Z' }],
          } as T;
        }
        if (route === '/sessions') return { items: [] } as T;
        if (route === '/skills/catalog') return { items: [] } as T;
        if (route === '/memories') return { items: [] } as T;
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

    render(<ZenWorkbenchApp client={client} initialCredentials={CREDS} />);
    fireEvent.click(await screen.findByTestId('open-settings-button'));

    // --- LLM live ---
    fireEvent.click(await screen.findByTestId('settings-nav-llm'));
    const saveProfileBtn = await screen.findByRole('button', { name: 'Save Profile' });
    expect(saveProfileBtn).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Delete profile primary' })).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: 'Edit profile backup' }));
    const secretInput = screen.getByLabelText('Provider API Key') as HTMLInputElement;
    fireEvent.change(secretInput, { target: { value: 'sk-super-secret' } });
    // Secret must never appear in the generated snippet
    expect(screen.getByTestId('settings-section-llm')).not.toHaveTextContent('sk-super-secret');

    // First save hits 409 conflict
    fireEvent.click(saveProfileBtn);
    expect(await screen.findByRole('status')).toHaveTextContent('409');

    // Second save succeeds and clears write-only apiKey input
    fireEvent.click(saveProfileBtn);
    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent('Saved profile "backup" (hot-reloaded)')
    );
    expect(secretInput.value).toBe('');

    const putCall = calls.filter((c) => c.method === 'PUT' && c.path === '/provider/profiles/backup').at(-1);
    expect(putCall?.body).toMatchObject({
      expected_revision: 4,
      api_key: 'sk-super-secret',
      models: [{ model: 'claude-3-7', display_name: 'Claude 3.7', supports_tools: true, supports_streaming: true }],
    });

    fireEvent.click(screen.getByRole('button', { name: 'Test profile backup' }));
    expect(await screen.findByTestId('provider-test-result')).toHaveTextContent('Provider reachable');

    fireEvent.click(screen.getByRole('button', { name: 'Delete profile backup' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm' }));
    await waitFor(() =>
      expect(calls.some((c) => c.method === 'DELETE' && c.path === '/provider/profiles/backup?expected_revision=5')).toBe(true)
    );

    // --- ZenKB live ---
    fireEvent.click(screen.getByTestId('settings-nav-zenkb'));
    await waitFor(() => expect(calls.some((c) => c.method === 'GET' && c.path === '/config/zenkb')).toBe(true));
    expect(screen.getByRole('button', { name: 'Save ZenKB Config' })).toBeEnabled();

    fireEvent.change(screen.getByLabelText('ZenKB Base URL'), { target: { value: 'http://127.0.0.1:9090' } });
    fireEvent.click(screen.getByRole('button', { name: 'Test Connection' }));
    expect(await screen.findByTestId('zenkb-test-result')).toHaveTextContent('ZenKB reachable');
    fireEvent.click(screen.getByRole('button', { name: 'Pin Instance ID' }));
    expect((screen.getByLabelText('ZenKB Expected Instance ID') as HTMLInputElement).value).toBe(instId);

    fireEvent.click(screen.getByRole('button', { name: 'Load Collections' }));
    const colList = await screen.findByTestId('zenkb-collections-list');
    expect(colList).toHaveTextContent('Engineering Docs');
    fireEvent.click(screen.getByRole('checkbox', { name: /Engineering Docs/ }));
    expect((screen.getByLabelText('ZenKB Collection IDs') as HTMLInputElement).value).toBe(colId);

    fireEvent.click(screen.getByLabelText('Enable ZenKB Integration'));
    // First save hits 409 and reloads rev 2
    fireEvent.click(screen.getByRole('button', { name: 'Save ZenKB Config' }));
    expect(await screen.findByRole('status')).toHaveTextContent('409');
    await waitFor(() =>
      expect(screen.getByTestId('settings-section-zenkb')).toHaveTextContent('rev 2')
    );

    // Re-apply desired state and save on rev 2
    fireEvent.click(screen.getByLabelText('Enable ZenKB Integration'));
    fireEvent.change(screen.getByLabelText('ZenKB Base URL'), { target: { value: 'http://127.0.0.1:9090' } });
    fireEvent.change(screen.getByLabelText('ZenKB Collection IDs'), { target: { value: colId } });
    fireEvent.click(screen.getByRole('button', { name: 'Save ZenKB Config' }));
    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent('Saved ZenKB config (rev 3) · hot-reloaded')
    );
    const zenkbPut = calls.filter((c) => c.method === 'PUT' && c.path === '/config/zenkb').at(-1);
    expect(zenkbPut?.body).toMatchObject({
      expected_revision: 2,
      enabled: true,
      base_url: 'http://127.0.0.1:9090',
      auth_mode: 'bearer_env',
      default_kb_ids: [colId],
    });
  });

  it('lights up live Web Search and Skills config when flags are enabled', async () => {
    const calls: Array<{ method: string; path: string; body?: unknown }> = [];
    let webSearchConflictOnce = true;
    let skillsConflictOnce = true;
    let webSearchRevision = 1;
    let skillsRevision = 1;
    let webSearchConfig: WebSearchConfigView = {
      enabled: false,
      provider: 'tavily',
      endpoint: 'https://api.tavily.com',
      api_key_env: 'TAVILY_API_KEY',
      has_secret: false,
      secret_hint: null as string | null,
      max_results: 5,
      safe_search: 'moderate' as const,
      allowed_domains: [] as string[],
      blocked_domains: [] as string[],
    };
    let skillsConfig = {
      extra_dirs: [] as string[],
      auto_refresh_catalog: true,
      default_workspace_skills: [] as string[],
      allowed_roots: ['workspace', 'profile'],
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
            workspace_id: 'ws-batch2',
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
              mcp_remote_write: false,
              mcp_controls: false,
              provider_control: false,
              provider_config_write: false,
              web_search_config: true,
              zenkb_config: false,
              skills_config_write: true,
              mcp_config_write: false,
              workspace_files: true,
              memories: true,
            },
          } as T;
        }
        if (route === '/config/web-search' && method === 'GET') {
          return {
            schema_version: 'zen.workbench/v1',
            revision: webSearchRevision,
            config: webSearchConfig,
          } as T;
        }
        if (route === '/config/web-search' && method === 'PUT') {
          if (webSearchConflictOnce) {
            webSearchConflictOnce = false;
            webSearchRevision = 2;
            throw new WorkbenchApiError(409, 'workbench.conflict', 'stale revision', false);
          }
          const body = init?.body as Record<string, unknown>;
          webSearchRevision = 3;
          webSearchConfig = {
            enabled: body.enabled as boolean,
            provider: body.provider as string,
            endpoint: body.endpoint as string,
            api_key_env: (body.api_key_env as string | null) ?? null,
            has_secret: true,
            secret_hint: 'tvly...99',
            max_results: body.max_results as number,
            safe_search: body.safe_search as 'moderate',
            allowed_domains: (body.allowed_domains as string[]) ?? [],
            blocked_domains: (body.blocked_domains as string[]) ?? [],
          };
          return {
            schema_version: 'zen.workbench/v1',
            revision: webSearchRevision,
            config: webSearchConfig,
            hot_reloaded: true,
          } as T;
        }
        if (route === '/config/web-search/test' && method === 'POST') {
          return {
            schema_version: 'zen.workbench/v1',
            result: {
              ok: true,
              status: 'ready',
              reason_code: 'web.check_ready',
              message: 'Tavily reachable',
              provider: 'tavily',
              latency_ms: 21,
            },
          } as T;
        }
        if (route === '/config/skills' && method === 'GET') {
          return {
            schema_version: 'zen.workbench/v1',
            revision: skillsRevision,
            config: skillsConfig,
          } as T;
        }
        if (route === '/config/skills' && method === 'PUT') {
          if (skillsConflictOnce) {
            skillsConflictOnce = false;
            skillsRevision = 2;
            throw new WorkbenchApiError(409, 'workbench.conflict', 'stale skills revision', false);
          }
          const body = init?.body as Record<string, unknown>;
          skillsRevision = 3;
          skillsConfig = {
            extra_dirs: (body.extra_dirs as string[]) ?? [],
            auto_refresh_catalog: body.auto_refresh_catalog as boolean,
            default_workspace_skills: (body.default_workspace_skills as string[]) ?? [],
            allowed_roots: ['workspace', 'profile'],
          };
          return {
            schema_version: 'zen.workbench/v1',
            revision: skillsRevision,
            config: skillsConfig,
            hot_reloaded: true,
          } as T;
        }
        if (route === '/skills/catalog') {
          return {
            items: [
              {
                skill_name: 'research',
                display_name: 'Research',
                description: 'Web research skill',
                package_version: '1.0.0',
                stages: [],
                is_attachable: true,
              },
            ],
          } as T;
        }
        if (route === '/sessions') return { items: [] } as T;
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

    render(<ZenWorkbenchApp client={client} initialCredentials={CREDS} />);
    fireEvent.click(await screen.findByTestId('open-settings-button'));

    // --- Web Search live ---
    fireEvent.click(await screen.findByTestId('settings-nav-web-search'));
    await waitFor(() =>
      expect(calls.some((c) => c.method === 'GET' && c.path === '/config/web-search')).toBe(true)
    );
    expect(screen.getByRole('button', { name: 'Save Web Search Config' })).toBeEnabled();
    expect(screen.getByRole('option', { name: /Brave Search \(snippet only\)/ })).toBeDisabled();

    const wsSecret = screen.getByLabelText('Web Search API Key') as HTMLInputElement;
    fireEvent.change(wsSecret, { target: { value: 'tvly-secret-9999' } });
    expect(screen.getByTestId('settings-section-web-search')).not.toHaveTextContent('tvly-secret-9999');

    fireEvent.click(screen.getByRole('button', { name: 'Test Connectivity' }));
    expect(await screen.findByTestId('web-search-test-result')).toHaveTextContent('Tavily reachable');

    // First save hits 409 and reloads rev 2
    fireEvent.click(screen.getByRole('button', { name: 'Save Web Search Config' }));
    expect(await screen.findByRole('status')).toHaveTextContent('409');
    await waitFor(() =>
      expect(screen.getByTestId('settings-section-web-search')).toHaveTextContent('rev 2')
    );

    fireEvent.click(screen.getByLabelText('Enable Web Search'));
    fireEvent.change(screen.getByLabelText('Allowed Domains'), { target: { value: 'docs.rs, github.com' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Web Search Config' }));
    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent('Saved web search config (rev 3) · hot-reloaded')
    );
    expect(wsSecret.value).toBe('');
    const wsPut = calls.filter((c) => c.method === 'PUT' && c.path === '/config/web-search').at(-1);
    expect(wsPut?.body).toMatchObject({
      expected_revision: 2,
      enabled: true,
      provider: 'tavily',
      api_key: 'tvly-secret-9999',
      allowed_domains: ['docs.rs', 'github.com'],
    });

    // --- Skills config live ---
    fireEvent.click(screen.getByTestId('settings-nav-skills'));
    const skillsSection = await screen.findByTestId('settings-section-skills');
    await waitFor(() =>
      expect(calls.some((c) => c.method === 'GET' && c.path === '/config/skills')).toBe(true)
    );
    expect(skillsSection).toHaveTextContent('Allowed roots: workspace, profile');
    expect(screen.getByRole('button', { name: 'Save Skills Config' })).toBeEnabled();

    fireEvent.change(screen.getByLabelText('Extra Skill Directories'), {
      target: { value: 'team-skills' },
    });
    fireEvent.click(await screen.findByRole('button', { name: 'research' }));
    expect((screen.getByLabelText('Default Workspace Skills') as HTMLInputElement).value).toBe(
      'research'
    );

    // First save hits 409 and reloads rev 2
    fireEvent.click(screen.getByRole('button', { name: 'Save Skills Config' }));
    expect(await screen.findByRole('status')).toHaveTextContent('409');
    await waitFor(() =>
      expect(screen.getByTestId('settings-section-skills')).toHaveTextContent('rev 2')
    );

    fireEvent.change(screen.getByLabelText('Extra Skill Directories'), {
      target: { value: 'team-skills' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'research' }));
    const catalogCallsBefore = calls.filter((c) => c.path.startsWith('/skills/catalog')).length;
    fireEvent.click(screen.getByRole('button', { name: 'Save Skills Config' }));
    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent('Saved skills config (rev 3) · hot-reloaded')
    );
    await waitFor(() =>
      expect(calls.filter((c) => c.path.startsWith('/skills/catalog')).length).toBeGreaterThan(
        catalogCallsBefore
      )
    );
    const skillsPut = calls.filter((c) => c.method === 'PUT' && c.path === '/config/skills').at(-1);
    expect(skillsPut?.body).toMatchObject({
      expected_revision: 2,
      extra_dirs: ['team-skills'],
      auto_refresh_catalog: true,
      default_workspace_skills: ['research'],
    });
  });

  it('lights up live MCP server config CRUD with structured header_envs and 409 recovery when mcp_config_write is enabled', async () => {
    const calls: Array<{ method: string; path: string; body?: unknown }> = [];
    let upsertConflictOnce = true;
    let remoteRev = 1;
    let servers = [
      {
        server_id: 'github_remote',
        display_name: 'GitHub Remote',
        enabled: true,
        transport: 'http',
        read_only: false,
        runtime_state: 'ready',
        active_mutation_grant_count: 1,
        descriptor_hint_conflicts: [],
      },
    ];
    let configs: Record<string, { revision: number; config: Record<string, unknown> }> = {
      github_remote: {
        revision: remoteRev,
        config: {
          server_id: 'github_remote',
          display_name: 'GitHub Remote',
          enabled: true,
          transport: 'http',
          url: 'https://mcp.github.example/mcp',
          header_envs: [
            { name: 'Authorization', env_var: 'GITHUB_TOKEN', value_format: 'bearer' },
          ],
          allow_localhost: false,
          allow_insecure_http: false,
          network_scope: 'https://mcp.github.example',
          startup_policy: 'manual',
          read_only: false,
          allowed_mutation_tools: ['create_issue'],
          mutation_risk_class: 'write_external',
        },
      },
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
            workspace_id: 'ws-batch3',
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
              mcp_write: true,
              mcp_remote_write: true,
              mcp_controls: true,
              provider_control: false,
              provider_config_write: false,
              web_search_config: false,
              zenkb_config: false,
              skills_config_write: false,
              mcp_config_write: true,
              workspace_files: true,
              memories: true,
            },
          } as T;
        }
        if (route === '/mcp/servers' && method === 'GET') {
          return { schema_version: 'zen.workbench/v1', items: servers } as T;
        }
        const cfgMatch = /^\/mcp\/servers\/([^/]+)\/config$/.exec(route);
        if (cfgMatch) {
          const sid = decodeURIComponent(cfgMatch[1]!);
          if (method === 'GET') {
            const entry = configs[sid];
            if (!entry) throw new WorkbenchApiError(404, 'workbench.not_found', 'missing', false);
            return {
              schema_version: 'zen.workbench/v1',
              server_id: sid,
              revision: entry.revision,
              config: entry.config,
            } as T;
          }
          if (method === 'PUT') {
            if (sid === 'github_remote' && upsertConflictOnce) {
              upsertConflictOnce = false;
              remoteRev = 2;
              configs.github_remote!.revision = 2;
              throw new WorkbenchApiError(409, 'workbench.conflict', 'stale revision', false);
            }
            const body = init?.body as Record<string, unknown>;
            const nextRev = (configs[sid]?.revision ?? 0) + 1;
            configs[sid] = {
              revision: nextRev,
              config: {
                server_id: sid,
                display_name: (body.display_name as string) || sid,
                enabled: Boolean(body.enabled),
                transport: body.transport,
                command: body.command,
                args: body.args ?? [],
                env_vars: body.env_vars ?? [],
                url: body.url,
                header_envs: body.header_envs ?? [],
                allow_localhost: Boolean(body.allow_localhost),
                allow_insecure_http: Boolean(body.allow_insecure_http),
                network_scope: body.transport !== 'stdio' ? 'https://mcp.github.example' : undefined,
                startup_policy: body.startup_policy ?? 'manual',
                read_only: Boolean(body.read_only),
                allowed_mutation_tools: body.allowed_mutation_tools ?? [],
                mutation_risk_class: body.mutation_risk_class,
              },
            };
            if (!servers.some((s) => s.server_id === sid)) {
              servers = [
                ...servers,
                {
                  server_id: sid,
                  display_name: (body.display_name as string) || sid,
                  enabled: Boolean(body.enabled),
                  transport: body.transport as string,
                  read_only: Boolean(body.read_only),
                  runtime_state: 'configured',
                  active_mutation_grant_count: 0,
                  descriptor_hint_conflicts: [],
                },
              ];
            }
            return {
              schema_version: 'zen.workbench/v1',
              server_id: sid,
              revision: nextRev,
              config: configs[sid]!.config,
              hot_reloaded: true,
            } as T;
          }
          if (method === 'DELETE') {
            delete configs[sid];
            servers = servers.filter((s) => s.server_id !== sid);
            return {
              schema_version: 'zen.workbench/v1',
              server_id: sid,
              deleted: true,
              revoked_grant_count: 2,
              hot_reloaded: true,
            } as T;
          }
        }
        if (route === '/sessions') return { items: [] } as T;
        if (route === '/skills/catalog') return { items: [] } as T;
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

    render(<ZenWorkbenchApp client={client} initialCredentials={CREDS} />);
    fireEvent.click(await screen.findByTestId('open-settings-button'));
    fireEvent.click(await screen.findByTestId('settings-nav-mcp'));

    const section = await screen.findByTestId('settings-section-mcp');
    const saveBtn = screen.getByRole('button', { name: 'Save MCP Server' });
    expect(saveBtn).toBeEnabled();

    // Load existing remote server config
    fireEvent.click(await screen.findByRole('button', { name: 'Edit MCP server github_remote' }));
    await waitFor(() =>
      expect(calls.some((c) => c.method === 'GET' && c.path === '/mcp/servers/github_remote/config')).toBe(true)
    );
    expect((screen.getByLabelText('MCP Authorization Bearer Env Var') as HTMLInputElement).value).toBe(
      'GITHUB_TOKEN'
    );
    expect(section).toHaveTextContent('Derived network_scope (read-only): https://mcp.github.example');

    // First save hits 409 conflict and reloads rev 2
    fireEvent.click(saveBtn);
    expect(await screen.findByRole('status')).toHaveTextContent('409');
    await waitFor(() => expect(section).toHaveTextContent('rev 2'));

    // Second save succeeds with structured header_envs and NO network_scope
    fireEvent.change(screen.getByLabelText('MCP X-API-Key Env Var'), {
      target: { value: 'GH_BACKUP_KEY' },
    });
    fireEvent.click(saveBtn);
    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent(
        'Saved MCP server "github_remote" (rev 3) · hot-reloaded'
      )
    );
    const remotePut = calls
      .filter((c) => c.method === 'PUT' && c.path === '/mcp/servers/github_remote/config')
      .at(-1)?.body as Record<string, unknown>;
    expect(remotePut).not.toHaveProperty('network_scope');
    expect(remotePut).toMatchObject({
      expected_revision: 2,
      transport: 'http',
      header_envs: [
        { name: 'Authorization', env_var: 'GITHUB_TOKEN', value_format: 'bearer' },
        { name: 'X-API-Key', env_var: 'GH_BACKUP_KEY', value_format: 'raw' },
      ],
    });

    // Create new read-only stdio server
    fireEvent.click(screen.getByRole('button', { name: 'New Server' }));
    fireEvent.change(screen.getByLabelText('MCP Server ID'), { target: { value: 'local_docs' } });
    fireEvent.click(saveBtn);
    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent(
        'Saved MCP server "local_docs" (rev 1) · hot-reloaded'
      )
    );
    const stdioPut = calls
      .filter((c) => c.method === 'PUT' && c.path === '/mcp/servers/local_docs/config')
      .at(-1)?.body as Record<string, unknown>;
    expect(stdioPut).toMatchObject({ expected_revision: 0, transport: 'stdio', read_only: true });
    expect(stdioPut).not.toHaveProperty('allowed_mutation_tools');
    expect(stdioPut).not.toHaveProperty('mutation_risk_class');

    // Delete newly created server
    fireEvent.click(await screen.findByRole('button', { name: 'Delete MCP server local_docs' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm' }));
    await waitFor(() =>
      expect(
        calls.some(
          (c) => c.method === 'DELETE' && c.path === '/mcp/servers/local_docs/config?expected_revision=1'
        )
      ).toBe(true)
    );
    expect(await screen.findByRole('status')).toHaveTextContent('revoked 2 grant(s)');
  });
});
