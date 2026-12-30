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
});
