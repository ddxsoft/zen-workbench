import { createServer } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PORT = Number(process.env.MOCK_WORKBENCH_PORT ?? 4173);
const distDir = resolve(dirname(fileURLToPath(import.meta.url)), '../dist');

let activeToken = '0123456789abcdef'.repeat(4);
const rotatedToken = 'fedcba9876543210'.repeat(4);

const sessions = new Map([
  [
    'sess-demo-1',
    {
      session_id: 'sess-demo-1',
      title: 'Demo Session',
      workspace_id: 'ws-local',
      lifecycle_state: 'active',
      active_stage: 'review',
      plan_mode: false,
      runtime_event_count: 2,
      last_event_type: 'TurnCompleted',
    },
  ],
]);

const transcripts = new Map([
  [
    'sess-demo-1',
    [
      {
        sequence_no: 1,
        role: 'assistant',
        text: 'Safe reply <script>window.__xss=1</script> [link](javascript:alert(1))',
        source_event_type: 'TurnCompleted',
        recorded_at: '2026-12-27T00:00:00Z',
      },
    ],
  ],
]);

let pendingInteraction = {
  interaction_id: 'int-plan-1',
  kind: 'plan_review',
  revision: 1,
  payload: {
    plan_id: 'plan-1',
    plan_revision: 1,
    digest: 'sha256:plan-digest',
    markdown: '### Execution Plan\n1. Inspect workspace\n2. Verify tests',
  },
};

let pendingApprovals = [
  {
    schema_version: 'zen.workbench/v1',
    approval_request_id: 'apr-write-1',
    session_id: 'sess-demo-1',
    approval_state: 'pending',
    requested_action: 'Write file src/demo.ts',
    classification: 'workspace_write',
    allowed_scopes: ['once', 'session'],
    risks: ['workspace_write'],
    cwd_relative: 'src',
    updated_at: '2026-12-27T00:00:00Z',
  },
];

let activeShells = [
  {
    handle_id: 'sh-1',
    command_preview: 'cargo check',
    status: 'running',
    elapsed_ms: 1200,
    completed: false,
    progress_tail: [],
    artifact_id: 'art-1',
    content_trust: 'untrusted_external_tool_output',
  },
];

let skillState = {
  session_id: 'sess-demo-1',
  revision: 1,
  active_stage: 'review',
  active: [],
  pending: [],
};

let mcpRemoteGrants = [
  {
    normalized_tool_name: 'mcp.github_remote.create_issue',
    risk_class: 'write_external',
    workspace_scope: null,
    network_scope: 'https://mcp.github.example',
    approval_mode: 'once',
    is_active: true,
  },
];

let memories = [
  {
    memory_id: 'mem-1',
    workspace_id: 'ws-local',
    scope: 'workspace',
    title: 'Alpha Rule',
    content: 'Keep outputs deterministic',
    authority_level: 'canonical',
    external_scope: 'proj-alpha',
  },
];

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
};

function sendJson(res, status, data) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(data));
}

function readBody(req) {
  return new Promise((resolveBody) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      try {
        resolveBody(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {});
      } catch {
        resolveBody({});
      }
    });
  });
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', `http://127.0.0.1:${PORT}`);
  const pathname = url.pathname;

  // Test control endpoint to simulate token rotation
  if (pathname === '/__test/rotate-token' && req.method === 'POST') {
    activeToken = rotatedToken;
    return sendJson(res, 200, { token: activeToken });
  }
  if (pathname === '/__test/reset-token' && req.method === 'POST') {
    activeToken = '0123456789abcdef'.repeat(4);
    return sendJson(res, 200, { token: activeToken });
  }

  if (pathname.startsWith('/api/workbench/v1/')) {
    const auth = req.headers.authorization ?? '';
    if (auth !== `Bearer ${activeToken}`) {
      return sendJson(res, 401, {
        schema_version: 'zen.workbench.error/v1',
        error: 'workbench.unauthenticated',
        message: 'missing or invalid workbench bearer token',
        retryable: false,
      });
    }

    const sub = pathname.slice('/api/workbench/v1'.length);

    if (sub === '/capabilities' && req.method === 'GET') {
      return sendJson(res, 200, {
        schema_version: 'zen.workbench/v1',
        edition: 'personal',
        workspace_id: 'ws-local',
        listen_address: `127.0.0.1:${PORT}`,
        max_sse_connections: 8,
        features: {
          session_context_read: true,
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
          provider_control: true,
          provider_config_write: false,
          web_search_config: false,
          zenkb_config: false,
          skills_config_write: false,
          mcp_config_write: false,
          workspace_files: true,
          memories: true,
        },
      });
    }

    if (sub === '/sessions' && req.method === 'GET') {
      return sendJson(res, 200, { schema_version: 'zen.workbench/v1', items: Array.from(sessions.values()) });
    }
    if (sub === '/sessions' && req.method === 'POST') {
      const body = await readBody(req);
      const id = `sess-${Date.now()}`;
      const created = {
        schema_version: 'zen.workbench/v1',
        session_id: id,
        title: body.title ?? 'New Session',
        workspace_id: 'ws-local',
        lifecycle_state: 'active',
        active_stage: null,
        plan_mode: false,
      };
      sessions.set(id, created);
      transcripts.set(id, []);
      return sendJson(res, 201, created);
    }

    const sessionMatch = /^\/sessions\/([^/]+)$/.exec(sub);
    if (sessionMatch && req.method === 'GET') {
      const s = sessions.get(sessionMatch[1]);
      if (!s) return sendJson(res, 404, { schema_version: 'zen.workbench.error/v1', error: 'workbench.not_found', message: 'not found', retryable: false });
      return sendJson(res, 200, { schema_version: 'zen.workbench/v1', ...s });
    }

    if (sub === '/sessions/sess-demo-1/context' && req.method === 'GET') {
      return sendJson(res, 200, {
        state: 'available',
        estimated_input_units: 5401,
        hard_input_limit_units: 8192,
        saved_units: -42,
        actual_input_tokens: 5279,
        constraint_coverage: { verified: 3, required: 3 },
        source_units: { system: 431, replay: 1730, tool_schema: 928, current_user: 2312 },
        drop_reasons: [{ reason: 'history_removed', count: 2 }],
      });
    }

    const transcriptMatch = /^\/sessions\/([^/]+)\/transcript$/.exec(sub);
    if (transcriptMatch && req.method === 'GET') {
      return sendJson(res, 200, {
        schema_version: 'zen.workbench/v1',
        session_id: transcriptMatch[1],
        runtime_event_count: 2,
        latest_sequence_no: 2,
        items: transcripts.get(transcriptMatch[1]) ?? [],
      });
    }

    const turnsMatch = /^\/sessions\/([^/]+)\/turns$/.exec(sub);
    if (turnsMatch && req.method === 'POST') {
      const body = await readBody(req);
      const list = transcripts.get(turnsMatch[1]) ?? [];
      list.push({ sequence_no: list.length + 1, role: 'user', text: body.prompt });
      list.push({ sequence_no: list.length + 1, role: 'assistant', text: `Echo: ${body.prompt}` });
      transcripts.set(turnsMatch[1], list);
      return sendJson(res, 202, {
        schema_version: 'zen.workbench/v1',
        session_id: turnsMatch[1],
        turn_id: 'turn-live-1',
        status: 'accepted',
        events_url: `/api/workbench/v1/sessions/${turnsMatch[1]}/events`,
      });
    }

    if (/^\/sessions\/([^/]+)\/turns\/[^/]+\/cancel$/.test(sub) && req.method === 'POST') {
      return sendJson(res, 200, { schema_version: 'zen.workbench/v1', cancelled: true });
    }

    const eventsMatch = /^\/sessions\/([^/]+)\/events$/.exec(sub);
    if (eventsMatch && req.method === 'GET') {
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-store',
        connection: 'keep-alive',
      });
      const ev = {
        schema_version: 'zen.workbench.events/v1',
        session_id: eventsMatch[1],
        sequence_no: 10,
        event_type: 'ToolCallCompleted',
        recorded_at: '2026-12-27T00:00:00Z',
        payload: {
          run_id: 'prog-1',
          stop_directive: {
            category: 'blocker_stop',
            reason: 'Policy guardrail paused execution',
            allowed_next_action: 'Inspect artifact and confirm next step',
            recovery_of: 'prog-0',
          },
        },
      };
      res.write(`id: 10\nevent: ToolCallCompleted\ndata: ${JSON.stringify(ev)}\n\n`);
      const timer = setInterval(() => res.write(': keepalive\n\n'), 5000);
      req.on('close', () => clearInterval(timer));
      return;
    }

    if (/^\/sessions\/[^/]+\/approvals$/.test(sub) && req.method === 'GET') {
      return sendJson(res, 200, { schema_version: 'zen.workbench/v1', items: pendingApprovals });
    }
    if (/^\/approvals\/[^/]+\/respond$/.test(sub) && req.method === 'POST') {
      pendingApprovals = [];
      return sendJson(res, 200, {
        schema_version: 'zen.workbench/v1',
        approval_request_id: 'apr-write-1',
        approval_state: 'approved',
        effective_scope: 'once',
        task_id: 't1',
        session_id: 'sess-demo-1',
      });
    }
    if (/^\/sessions\/[^/]+\/interaction$/.test(sub) && req.method === 'GET') {
      return sendJson(res, 200, { schema_version: 'zen.workbench/v1', interaction: pendingInteraction });
    }
    if (/^\/sessions\/[^/]+\/interaction\/[^/]+\/resolve$/.test(sub) && req.method === 'POST') {
      pendingInteraction = null;
      return sendJson(res, 200, { schema_version: 'zen.workbench/v1', resolved: true });
    }
    if (/^\/sessions\/([^/]+)\/shell-runs$/.test(sub) && req.method === 'GET') {
      return sendJson(res, 200, {
        schema_version: 'zen.workbench/v1',
        session_id: 'sess-demo-1',
        active: activeShells,
        recent_completed: [],
      });
    }
    if (/^\/sessions\/[^/]+\/shell-runs\/([^/]+)\/cancel$/.test(sub) && req.method === 'POST') {
      activeShells = [];
      return sendJson(res, 200, { schema_version: 'zen.workbench/v1', cancelled: true });
    }
    if (sub === '/programs/runs' && req.method === 'GET') {
      return sendJson(res, 200, { schema_version: 'zen.workbench/v1', items: [] });
    }
    if (sub === '/skills/catalog' && req.method === 'GET') {
      return sendJson(res, 200, {
        schema_version: 'zen.workbench/v1',
        workspace_id: 'ws-local',
        items: [
          {
            skill_name: 'skill.demo',
            display_name: 'Demo Skill',
            description: 'Workflow skill',
            package_version: '1.0.0',
            stages: ['review', 'plan'],
            is_attachable: true,
          },
        ],
      });
    }
    if (/^\/sessions\/[^/]+\/skills$/.test(sub) && req.method === 'GET') {
      return sendJson(res, 200, { schema_version: 'zen.workbench/v1', ...skillState });
    }
    if (/^\/sessions\/[^/]+\/skills\/prepare$/.test(sub) && req.method === 'POST') {
      skillState = {
        ...skillState,
        pending: [
          {
            proposal_id: 'prop-1',
            skill_name: 'skill.demo',
            status: 'pending',
            content_identity_digest: 'abcdef1234567890',
          },
        ],
      };
      return sendJson(res, 200, { schema_version: 'zen.workbench/v1', proposal_id: 'prop-1' });
    }
    if (/^\/sessions\/[^/]+\/skills\/confirm$/.test(sub) && req.method === 'POST') {
      skillState = {
        ...skillState,
        revision: skillState.revision + 1,
        pending: [],
        active: [{ skill_name: 'skill.demo', content_identity_digest: 'abcdef1234567890' }],
      };
      return sendJson(res, 200, { schema_version: 'zen.workbench/v1', session_id: 'sess-demo-1', state: skillState });
    }
    if (/^\/sessions\/[^/]+\/skills\/stage$/.test(sub) && req.method === 'PUT') {
      const body = await readBody(req);
      skillState = { ...skillState, revision: skillState.revision + 1, active_stage: body.stage };
      return sendJson(res, 200, { schema_version: 'zen.workbench/v1', session_id: 'sess-demo-1', state: skillState });
    }
    if (sub === '/mcp/servers' && req.method === 'GET') {
      return sendJson(res, 200, {
        schema_version: 'zen.workbench/v1',
        items: [
          {
            server_id: 'srv-local',
            display_name: 'Local MCP',
            enabled: true,
            transport: 'stdio',
            read_only: false,
            runtime_state: 'connected',
            grant_status: 'ready',
            active_mutation_grant_count: 1,
            mutation_risk_class: 'write_workspace',
            mutation_scope: 'docs/',
            network_scope: null,
            descriptor_hint_conflicts: [],
          },
          {
            server_id: 'github_remote',
            display_name: 'GitHub Remote',
            enabled: true,
            transport: 'http',
            read_only: false,
            runtime_state: 'ready',
            grant_status: mcpRemoteGrants.length > 0 ? 'partial' : 'missing',
            active_mutation_grant_count: mcpRemoteGrants.length,
            mutation_risk_class: 'write_external',
            mutation_scope: null,
            network_scope: 'https://mcp.github.example',
            descriptor_hint_conflicts: ['conflict_issue'],
          },
        ],
      });
    }
    const mcpCheckMatch = /^\/mcp\/servers\/([^/]+)\/check$/.exec(sub);
    if (mcpCheckMatch && req.method === 'POST') {
      const serverId = decodeURIComponent(mcpCheckMatch[1]);
      if (serverId === 'github_remote') {
        mcpRemoteGrants = [
          {
            normalized_tool_name: 'mcp.github_remote.create_issue',
            risk_class: 'write_external',
            workspace_scope: null,
            network_scope: 'https://mcp.github.example',
            approval_mode: 'once',
            is_active: true,
          },
        ];
      }
      const serverSnapshot = {
        server_id: serverId,
        display_name: serverId === 'github_remote' ? 'GitHub Remote' : 'Local MCP',
        enabled: true,
        transport: serverId === 'github_remote' ? 'http' : 'stdio',
        read_only: false,
        runtime_state: 'ready',
        reason_code: 'mcp.ready',
        grant_status: serverId === 'github_remote' ? 'partial' : 'ready',
        active_mutation_grant_count: 1,
        mutation_risk_class: serverId === 'github_remote' ? 'write_external' : 'write_workspace',
        mutation_scope: serverId === 'github_remote' ? null : 'docs/',
        network_scope: serverId === 'github_remote' ? 'https://mcp.github.example' : null,
        descriptor_hint_conflicts: serverId === 'github_remote' ? ['conflict_issue'] : [],
      };
      return sendJson(res, 200, {
        schema_version: 'zen.workbench/v1',
        server: serverSnapshot,
        check: {
          checked_at: '2026-12-27T12:00:00Z',
          runtime_state: 'ready',
          reason_code: 'mcp.ready',
          startup_result: 'ready',
          transport_error_category: null,
          grant_status: serverSnapshot.grant_status,
          active_mutation_grant_count: 1,
          mutation_scope: serverSnapshot.mutation_scope,
          descriptor_hint_conflicts: serverSnapshot.descriptor_hint_conflicts,
          tool_count: 3,
          resource_count: 0,
          message: 'Remote MCP probe succeeded',
        },
        grants: serverId === 'github_remote' ? mcpRemoteGrants : [],
      });
    }
    const mcpRevokeOneMatch = /^\/mcp\/servers\/([^/]+)\/grants\/([^/]+)$/.exec(sub);
    if (mcpRevokeOneMatch && req.method === 'DELETE') {
      const serverId = decodeURIComponent(mcpRevokeOneMatch[1]);
      const toolName = decodeURIComponent(mcpRevokeOneMatch[2]);
      mcpRemoteGrants = mcpRemoteGrants.filter((g) => g.normalized_tool_name !== toolName);
      return sendJson(res, 200, {
        schema_version: 'zen.workbench/v1',
        server_id: serverId,
        normalized_tool_name: toolName,
        revoked: true,
        server: {
          server_id: serverId,
          display_name: 'GitHub Remote',
          enabled: true,
          transport: 'http',
          read_only: false,
          runtime_state: 'ready',
          grant_status: mcpRemoteGrants.length > 0 ? 'partial' : 'missing',
          active_mutation_grant_count: mcpRemoteGrants.length,
          mutation_risk_class: 'write_external',
          mutation_scope: null,
          network_scope: 'https://mcp.github.example',
          descriptor_hint_conflicts: ['conflict_issue'],
        },
      });
    }
    const mcpRevokeAllMatch = /^\/mcp\/servers\/([^/]+)\/grants$/.exec(sub);
    if (mcpRevokeAllMatch && req.method === 'DELETE') {
      const serverId = decodeURIComponent(mcpRevokeAllMatch[1]);
      const count = mcpRemoteGrants.length;
      mcpRemoteGrants = [];
      return sendJson(res, 200, {
        schema_version: 'zen.workbench/v1',
        server_id: serverId,
        revoked_count: count,
        server: {
          server_id: serverId,
          display_name: 'GitHub Remote',
          enabled: true,
          transport: 'http',
          read_only: false,
          runtime_state: 'ready',
          grant_status: 'missing',
          active_mutation_grant_count: 0,
          mutation_risk_class: 'write_external',
          mutation_scope: null,
          network_scope: 'https://mcp.github.example',
          descriptor_hint_conflicts: ['conflict_issue'],
        },
      });
    }
    if (sub === '/mcp/grants' && req.method === 'GET') {
      const serverId = url.searchParams.get('server_id') ?? 'srv-local';
      return sendJson(res, 200, {
        schema_version: 'zen.workbench/v1',
        server_id: serverId,
        items:
          serverId === 'github_remote'
            ? mcpRemoteGrants
            : [
                {
                  normalized_tool_name: 'srv-local.write_doc',
                  risk_class: 'write_workspace',
                  workspace_scope: 'docs/',
                  is_active: true,
                },
              ],
      });
    }
    if (/^\/sessions\/[^/]+\/files$/.test(sub) && req.method === 'GET') {
      const dir = url.searchParams.get('path') ?? '.';
      const entries =
        dir === 'sub'
          ? [{ path: 'sub/nested.txt', kind: 'file', size_bytes: 24 }]
          : [
              { path: 'sub', kind: 'dir', size_bytes: null },
              { path: 'README.md', kind: 'file', size_bytes: 120 },
              { path: 'image.bin', kind: 'file', size_bytes: 64 },
            ];
      return sendJson(res, 200, {
        schema_version: 'zen.workbench/v1',
        session_id: 'sess-demo-1',
        root_path: dir,
        truncated: false,
        entries,
      });
    }
    if (/^\/sessions\/[^/]+\/files\/content$/.test(sub) && req.method === 'GET') {
      const filePath = url.searchParams.get('path') ?? 'README.md';
      if (filePath === 'image.bin') {
        return sendJson(res, 200, {
          schema_version: 'zen.workbench/v1',
          session_id: 'sess-demo-1',
          path: filePath,
          binary: true,
          total_bytes: 64,
          offset_bytes: 0,
          next_offset_bytes: 64,
          eof: true,
          content: null,
          content_trust: 'untrusted_workspace_file',
        });
      }
      return sendJson(res, 200, {
        schema_version: 'zen.workbench/v1',
        session_id: 'sess-demo-1',
        path: filePath,
        binary: false,
        total_bytes: 28,
        offset_bytes: 0,
        next_offset_bytes: 28,
        eof: true,
        content: '# Zen Workbench Readme Line\n',
        content_trust: 'untrusted_workspace_file',
      });
    }
    if (/^\/sessions\/[^/]+\/files\/search$/.test(sub) && req.method === 'GET') {
      const q = url.searchParams.get('q') ?? '';
      return sendJson(res, 200, {
        schema_version: 'zen.workbench/v1',
        session_id: 'sess-demo-1',
        matches: [{ path: 'README.md', line_number: 1, line_preview: `Matched: ${q}` }],
        truncated: false,
      });
    }
    if (sub === '/memories' && req.method === 'GET') {
      return sendJson(res, 200, { schema_version: 'zen.workbench/v1', items: memories, truncated: false });
    }
    if (sub === '/memories/recall' && req.method === 'POST') {
      return sendJson(res, 200, {
        schema_version: 'zen.workbench/v1',
        state: 'ok',
        summary: 'Recalled canonical workspace guidance',
        citations: memories.map((m) => ({
          memory_id: m.memory_id,
          title: m.title,
          authority_level: m.authority_level,
          external_scope: m.external_scope,
        })),
      });
    }
    const delMem = /^\/memories\/([^/]+)$/.exec(sub);
    if (delMem && req.method === 'DELETE') {
      memories = memories.filter((m) => m.memory_id !== delMem[1]);
      return sendJson(res, 200, { schema_version: 'zen.workbench/v1', deleted: true });
    }
    if (sub === '/approvals/remembered' && req.method === 'GET') {
      return sendJson(res, 200, { schema_version: 'zen.workbench/v1', items: [] });
    }
    if (sub === '/ops/execpolicy' && req.method === 'GET') {
      return sendJson(res, 200, { schema_version: 'zen.workbench/v1', execpolicy_digest: 'sha256:demo' });
    }
    if (sub === '/ops/metrics' && req.method === 'GET') {
      return sendJson(res, 200, {
        schema_version: 'zen.ops.metrics/v1',
        human_interaction: {
          approval_wait_ms_p50: 420,
          approval_wait_ms_max: 1200,
        },
        autonomy: {
          max_continuous_autonomous_ms: 18500,
          pause_reasons: { approval_required: 2 },
        },
        managed_programs: {
          runs_total: 4,
          recovered: 1,
          outcome_unknown: 0,
        },
        by_skill_version: [
          { skill_name: 'skill.demo', skill_version: '1.0.0', model: 'gpt-4.1', task_count: 2, total_tokens: 4200 },
        ],
        llm_usage: {
          by_provider_model: [{ provider: 'openai', model: 'gpt-4.1', calls: 3, total_tokens: 12500 }],
        },
      });
    }
    if (sub === '/provider/status' && req.method === 'GET') {
      return sendJson(res, 200, {
        schema_version: 'zen.workbench/v1',
        status: {
          provider: 'openai',
          active_model: 'gpt-4.1',
          active_profile_name: 'default',
          runtime_implementation: 'live',
          configured_model_count: 1,
        },
      });
    }
    if (sub === '/provider/models' && req.method === 'GET') {
      return sendJson(res, 200, {
        schema_version: 'zen.workbench/v1',
        active_model: 'gpt-4.1',
        models: [{ model: 'gpt-4.1', display_name: 'GPT-4.1', supports_tools: true, supports_streaming: true }],
      });
    }
    if (sub === '/provider/profiles' && req.method === 'GET') {
      return sendJson(res, 200, {
        schema_version: 'zen.workbench/v1',
        active_profile_name: 'default',
        profiles: [{ profile_name: 'default', provider: 'openai', active_model: 'gpt-4.1', model_count: 1 }],
      });
    }

    return sendJson(res, 404, {
      schema_version: 'zen.workbench.error/v1',
      error: 'workbench.not_found',
      message: 'not found',
      retryable: false,
    });
  }

  // Static SPA hosting matching zen-personal behavior
  const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  let target = join(distDir, rel);
  if (!existsSync(target) && !extname(rel)) {
    target = join(distDir, 'index.html');
  }
  if (!existsSync(target)) {
    res.writeHead(404);
    res.end('Not found');
    return;
  }
  const contentType = MIME[extname(target)] ?? 'application/octet-stream';
  res.writeHead(200, { 'content-type': contentType, 'cache-control': 'no-store' });
  res.end(readFileSync(target));
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`Mock workbench server listening on http://127.0.0.1:${PORT}`);
});
