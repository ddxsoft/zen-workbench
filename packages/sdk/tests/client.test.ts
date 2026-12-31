import { describe, expect, it } from 'vitest';
import { WorkbenchClient } from '../src/client.js';
import {
  WorkbenchApiError,
  type WorkbenchRequestInit,
  type WorkbenchTransport,
} from '../src/transport/types.js';

interface RecordedCall {
  path: string;
  init?: WorkbenchRequestInit;
}

function createMockTransport() {
  const calls: RecordedCall[] = [];
  const transport: WorkbenchTransport = {
    kind: 'browser-same-origin',
    supportsCrossPortInstances: false,
    getCredentials: () => ({ baseUrl: '/api/workbench/v1', bearerToken: 'a'.repeat(64) }),
    setCredentials: () => {},
    async fetchJson<T>(path: string, init?: WorkbenchRequestInit): Promise<T> {
      calls.push({ path, init });
      return { schema_version: 'zen.workbench/v1' } as T;
    },
    async openEventStream() {},
  };
  return { calls, transport };
}

describe('WorkbenchClient', () => {
  it('omits the active session when saving workspace memory and preserves session-scoped writes', async () => {
    const { calls, transport } = createMockTransport();
    const client = new WorkbenchClient(transport);
    const memory = {
      workspace_id: 'ws-1',
      external_scope: 'project:demo',
      title: 'Demo',
      content: 'A workspace note',
    };
    const request = { ...memory, scope: 'WORKSPACE', session_id: 'session-1' };
    await client.rememberMemory(request);
    expect(calls[0]).toStrictEqual({
      path: '/memories',
      init: { method: 'POST', body: { ...memory, scope: 'WORKSPACE' } },
    });
    expect(request.session_id).toBe('session-1');

    const session = { ...request, scope: 'SESSION' };
    await client.rememberMemory(session);
    expect(calls[1]?.init?.body).toStrictEqual(session);
  });

  it('serializes wire-accurate paths, methods, queries, and bodies matching OpenAPI 3.1 contract', async () => {
    const { calls, transport } = createMockTransport();
    const client = new WorkbenchClient(transport);

    await client.createSession({ title: 'Demo' });
    await client.respondApproval('apr-1', {
      decision: 'approve',
      approval_scope: 'once',
      expected_updated_at: '2026-12-27T00:00:00Z',
    });
    await client.resolveInteraction('sess-1', 'int-1', {
      revision: 2,
      decision: { kind: 'answer_text', text: 'yes' },
    });
    await client.prepareSessionSkill('sess-1', { skill_name: 'skill.demo' });
    await client.confirmSessionSkill('sess-1', {
      skill_name: 'skill.demo',
      proposal_id: 'prop-1',
      expected_revision: 1,
    });
    await client.searchSessionFiles('sess-1', { q: 'hello', limit: 25 });
    await client.listMemories({ external_scope: 'proj-alpha', limit: 20 });
    await client.switchProviderModel({ model: 'gpt-4.1' });
    await client.listMcpGrants('srv-1');
    await client.readOutputArtifact('sess-1', 'art-1', {
      stream: 'stdout',
      offset_bytes: 0,
      limit_bytes: 4096,
      grep_pattern: 'ERR',
    });

    expect(calls[0]).toEqual({
      path: '/sessions',
      init: { method: 'POST', body: { title: 'Demo' } },
    });
    expect(calls[1]).toEqual({
      path: '/approvals/apr-1/respond',
      init: {
        method: 'POST',
        body: {
          decision: 'approve',
          approval_scope: 'once',
          expected_updated_at: '2026-12-27T00:00:00Z',
        },
      },
    });
    expect(calls[2]).toEqual({
      path: '/sessions/sess-1/interaction/int-1/resolve',
      init: {
        method: 'POST',
        body: {
          revision: 2,
          decision: { kind: 'answer_text', text: 'yes' },
        },
      },
    });
    expect(calls[5]?.path).toBe('/sessions/sess-1/files/search?q=hello&limit=25');
    expect(calls[6]?.path).toBe('/memories?external_scope=proj-alpha&limit=20');
    expect(calls[7]).toEqual({
      path: '/provider/model',
      init: { method: 'PUT', body: { model: 'gpt-4.1' } },
    });
    expect(calls[8]?.path).toBe('/mcp/grants?server_id=srv-1');
    expect(calls[9]?.path).toBe(
      '/sessions/sess-1/output-artifacts/art-1?stream=stdout&offset_bytes=0&limit_bytes=4096&grep_pattern=ERR'
    );
  });

  it('serializes controlled MCP check and revoke operations with encoded path parameters and propagates 409/404/400 errors', async () => {
    const { calls, transport } = createMockTransport();
    const client = new WorkbenchClient(transport);

    await client.checkMcpServer('github_remote');
    await client.revokeMcpServerGrants('github_remote');
    await client.revokeMcpToolGrant('github_remote', 'mcp.github_remote.create/issue');

    expect(calls[0]).toEqual({
      path: '/mcp/servers/github_remote/check',
      init: { method: 'POST', body: {} },
    });
    expect(calls[1]).toEqual({
      path: '/mcp/servers/github_remote/grants',
      init: { method: 'DELETE' },
    });
    expect(calls[2]).toEqual({
      path: '/mcp/servers/github_remote/grants/mcp.github_remote.create%2Fissue',
      init: { method: 'DELETE' },
    });

    for (const [status, code] of [
      [409, 'workbench.conflict'],
      [404, 'workbench.not_found'],
      [400, 'workbench.invalid_input'],
    ] as const) {
      const failingTransport: WorkbenchTransport = {
        ...transport,
        async fetchJson() {
          throw new WorkbenchApiError(status, code, `failed with ${status}`, false);
        },
      };
      const failingClient = new WorkbenchClient(failingTransport);
      await expect(failingClient.checkMcpServer('github_remote')).rejects.toMatchObject({
        status,
        code,
      });
    }
  });

  it('serializes batch 1 provider profile CRUD/test and ZenKB config operations and propagates 409/400 errors', async () => {
    const { calls, transport } = createMockTransport();
    const client = new WorkbenchClient(transport);

    const profileBody = {
      expected_revision: 2,
      provider: 'openai_compatible',
      api_format: 'openai_chat',
      base_url: 'https://api.example.com/v1',
      api_key_env: 'EXAMPLE_API_KEY',
      default_model: 'gpt-4.1',
      models: [
        {
          model: 'gpt-4.1',
          display_name: 'GPT-4.1',
          max_context_units: 128000,
          supports_tools: true,
          supports_streaming: true,
        },
      ],
    };

    await client.upsertProviderProfile('team/primary', profileBody);
    await client.testProviderProfile('team/primary');
    await client.deleteProviderProfile('team/primary', 3);

    const zenkbBody = {
      expected_revision: 1,
      enabled: true,
      base_url: 'http://127.0.0.1:8080',
      auth_mode: 'bearer_env' as const,
      api_key_env: 'ZENKB_API_KEY',
      default_kb_ids: ['11111111-1111-4111-8111-111111111111'],
      retrieval: {
        mode: 'hybrid' as const,
        top_k: 8,
        score_threshold: 0.35,
        timeout_ms: 10000,
        include_citations: true,
      },
      expected_instance_id: '22222222-2222-4222-8222-222222222222',
    };
    const testZenKbBody = {
      base_url: 'http://127.0.0.1:8080',
      auth_mode: 'bearer_env' as const,
      api_key_env: 'ZENKB_API_KEY',
      timeout_ms: 5000,
    };

    await client.getZenKbConfig();
    await client.updateZenKbConfig(zenkbBody);
    await client.testZenKbConfig(testZenKbBody);
    await client.testZenKbConfig();
    await client.listZenKbCollections();

    expect(calls[0]).toEqual({
      path: '/provider/profiles/team%2Fprimary',
      init: { method: 'PUT', body: profileBody },
    });
    expect(calls[1]).toEqual({
      path: '/provider/profiles/team%2Fprimary/test',
      init: { method: 'POST', body: {} },
    });
    expect(calls[2]).toEqual({
      path: '/provider/profiles/team%2Fprimary?expected_revision=3',
      init: { method: 'DELETE' },
    });
    expect(calls[3]).toEqual({ path: '/config/zenkb', init: undefined });
    expect(calls[4]).toEqual({
      path: '/config/zenkb',
      init: { method: 'PUT', body: zenkbBody },
    });
    expect(calls[5]).toEqual({
      path: '/config/zenkb/test',
      init: { method: 'POST', body: testZenKbBody },
    });
    expect(calls[6]).toEqual({
      path: '/config/zenkb/test',
      init: { method: 'POST', body: {} },
    });
    expect(calls[7]).toEqual({ path: '/config/zenkb/collections', init: undefined });

    for (const [status, code] of [
      [409, 'workbench.conflict'],
      [400, 'workbench.invalid_input'],
    ] as const) {
      const failingClient = new WorkbenchClient({
        ...transport,
        async fetchJson() {
          throw new WorkbenchApiError(status, code, `failed with ${status}`, false);
        },
      });
      await expect(failingClient.upsertProviderProfile('p1', profileBody)).rejects.toMatchObject({
        status,
        code,
      });
      await expect(failingClient.updateZenKbConfig(zenkbBody)).rejects.toMatchObject({
        status,
        code,
      });
    }
  });

  it('serializes batch 2 web search and skills config operations and propagates 409/400 errors', async () => {
    const { calls, transport } = createMockTransport();
    const client = new WorkbenchClient(transport);

    const webSearchBody = {
      expected_revision: 1,
      enabled: true,
      provider: 'tavily' as const,
      endpoint: 'https://api.tavily.com',
      api_key_env: 'TAVILY_API_KEY',
      max_results: 5,
      safe_search: 'moderate' as const,
      allowed_domains: ['docs.rs'],
      blocked_domains: [],
    };
    const testWebSearchBody = {
      provider: 'tavily' as const,
      endpoint: 'https://api.tavily.com',
      api_key_env: 'TAVILY_API_KEY',
    };
    const skillsBody = {
      expected_revision: 2,
      extra_dirs: ['team-skills'],
      auto_refresh_catalog: true,
      default_workspace_skills: ['research'],
    };

    await client.getWebSearchConfig();
    await client.updateWebSearchConfig(webSearchBody);
    await client.testWebSearchConfig(testWebSearchBody);
    await client.testWebSearchConfig();
    await client.getSkillsConfig();
    await client.updateSkillsConfig(skillsBody);

    expect(calls[0]).toEqual({ path: '/config/web-search', init: undefined });
    expect(calls[1]).toEqual({
      path: '/config/web-search',
      init: { method: 'PUT', body: webSearchBody },
    });
    expect(calls[2]).toEqual({
      path: '/config/web-search/test',
      init: { method: 'POST', body: testWebSearchBody },
    });
    expect(calls[3]).toEqual({
      path: '/config/web-search/test',
      init: { method: 'POST', body: {} },
    });
    expect(calls[4]).toEqual({ path: '/config/skills', init: undefined });
    expect(calls[5]).toEqual({
      path: '/config/skills',
      init: { method: 'PUT', body: skillsBody },
    });

    for (const [status, code] of [
      [409, 'workbench.conflict'],
      [400, 'workbench.invalid_input'],
    ] as const) {
      const failingClient = new WorkbenchClient({
        ...transport,
        async fetchJson() {
          throw new WorkbenchApiError(status, code, `failed with ${status}`, false);
        },
      });
      await expect(failingClient.updateWebSearchConfig(webSearchBody)).rejects.toMatchObject({
        status,
        code,
      });
      await expect(failingClient.updateSkillsConfig(skillsBody)).rejects.toMatchObject({
        status,
        code,
      });
    }
  });

  it('serializes batch 3 MCP server config operations and propagates 409/400 errors', async () => {
    const { calls, transport } = createMockTransport();
    const client = new WorkbenchClient(transport);

    const mcpConfigBody = {
      expected_revision: 1,
      display_name: 'GitHub Remote',
      enabled: true,
      transport: 'http' as const,
      url: 'https://mcp.example.com/mcp',
      header_envs: [
        { name: 'Authorization' as const, env_var: 'GITHUB_TOKEN', value_format: 'bearer' as const },
      ],
      startup_policy: 'manual' as const,
      read_only: false,
      mutation_risk_class: 'write_external',
      allowed_mutation_tools: ['create_issue'],
    };

    await client.getMcpServerConfig('srv/remote');
    await client.upsertMcpServerConfig('srv/remote', mcpConfigBody);
    await client.deleteMcpServerConfig('srv/remote', 2);

    expect(calls[0]).toEqual({ path: '/mcp/servers/srv%2Fremote/config', init: undefined });
    expect(calls[1]).toEqual({
      path: '/mcp/servers/srv%2Fremote/config',
      init: { method: 'PUT', body: mcpConfigBody },
    });
    expect(calls[2]).toEqual({
      path: '/mcp/servers/srv%2Fremote/config?expected_revision=2',
      init: { method: 'DELETE' },
    });

    for (const [status, code] of [
      [409, 'workbench.conflict'],
      [400, 'workbench.invalid_input'],
    ] as const) {
      const failingClient = new WorkbenchClient({
        ...transport,
        async fetchJson() {
          throw new WorkbenchApiError(status, code, `failed with ${status}`, false);
        },
      });
      await expect(failingClient.upsertMcpServerConfig('srv', mcpConfigBody)).rejects.toMatchObject({
        status,
        code,
      });
      await expect(failingClient.deleteMcpServerConfig('srv', 2)).rejects.toMatchObject({
        status,
        code,
      });
    }
  });
});
