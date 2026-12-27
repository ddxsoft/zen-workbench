import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  WorkbenchApiError,
  type CapabilitiesResponse,
  type McpServerSnapshot,
  type McpToolGrantItem,
  type WorkbenchClient,
} from '@zen-agent/workbench-sdk';
import { McpPanel } from '../src/features/mcp/McpPanel.js';
import { useWorkbenchStore } from '../src/store/workbenchStore.js';

const remoteServer: McpServerSnapshot = {
  server_id: 'github_remote',
  display_name: 'GitHub Remote',
  enabled: true,
  transport: 'http',
  read_only: false,
  runtime_state: 'ready',
  reason_code: 'mcp.ready',
  grant_status: 'partial',
  active_mutation_grant_count: 1,
  mutation_risk_class: 'write_external',
  mutation_scope: null,
  network_scope: 'https://mcp.github.example',
  descriptor_hint_conflicts: ['conflict_issue'],
  next_action: null,
};

const remoteGrant: McpToolGrantItem = {
  normalized_tool_name: 'mcp.github_remote.create_issue',
  risk_class: 'write_external',
  workspace_scope: null,
  network_scope: 'https://mcp.github.example',
  approval_mode: 'single_use',
  policy_revision: 'v0.34.0-mcp-remote-write',
  expires_at: '2026-12-28T00:00:00Z',
  config_digest: 'sha256:abc',
  is_active: true,
};

const capabilities: CapabilitiesResponse = {
  schema_version: 'zen.workbench/v1',
  edition: 'personal',
  workspace_id: 'ws-local',
  listen_address: '127.0.0.1:4173',
  max_sse_connections: 8,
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
};

afterEach(() => {
  cleanup();
  useWorkbenchStore.setState({ client: null, capabilities: null });
});

describe('McpPanel controlled operations', () => {
  it('renders dual readiness badges, remote scope, check/409 handling, inline revoke-all confirmation, and single-grant revoke', async () => {
    let currentServer = { ...remoteServer };
    let currentGrants = [{ ...remoteGrant }];

    const checkMcpServer = vi
      .fn()
      .mockResolvedValueOnce({
        schema_version: 'zen.workbench/v1',
        server: currentServer,
        check: {
          checked_at: '2026-12-27T12:00:00Z',
          runtime_state: 'ready',
          reason_code: 'mcp.ready',
          startup_result: 'ready',
          transport_error_category: null,
          grant_status: 'partial',
          active_mutation_grant_count: 1,
          mutation_scope: null,
          descriptor_hint_conflicts: ['conflict_issue'],
          tool_count: 3,
          resource_count: 0,
          message: 'Remote MCP probe succeeded',
        },
        grants: currentGrants,
      })
      .mockRejectedValueOnce(
        new WorkbenchApiError(409, 'workbench.conflict', 'check already in flight', false)
      );

    const revokeMcpToolGrant = vi.fn().mockImplementation(async () => {
      currentGrants = [];
      currentServer = { ...currentServer, active_mutation_grant_count: 0, grant_status: 'missing' };
      return {
        schema_version: 'zen.workbench/v1',
        server_id: 'github_remote',
        normalized_tool_name: 'mcp.github_remote.create_issue',
        revoked: true as const,
        server: currentServer,
      };
    });

    const revokeMcpServerGrants = vi.fn().mockImplementation(async () => {
      currentGrants = [];
      currentServer = { ...currentServer, active_mutation_grant_count: 0, grant_status: 'missing' };
      return {
        schema_version: 'zen.workbench/v1',
        server_id: 'github_remote',
        revoked_count: 1,
        server: currentServer,
      };
    });

    const mockClient = {
      listMcpServers: vi.fn().mockImplementation(async () => ({
        schema_version: 'zen.workbench/v1',
        items: [currentServer],
      })),
      listMcpGrants: vi.fn().mockImplementation(async () => ({
        schema_version: 'zen.workbench/v1',
        server_id: 'github_remote',
        items: currentGrants,
      })),
      checkMcpServer,
      revokeMcpServerGrants,
      revokeMcpToolGrant,
    } as unknown as WorkbenchClient;

    useWorkbenchStore.setState({
      client: mockClient,
      capabilities,
      reportError: vi.fn(),
    });

    render(<McpPanel />);

    await waitFor(() => {
      expect(screen.getByText('GitHub Remote')).toBeTruthy();
    });

    // Dual readiness badges & CLI/TOML boundary notice
    expect(screen.getByText(/Stdio Write \(Docker\)/i)).toBeTruthy();
    expect(screen.getByText(/Remote Write \(HTTP\/SSE\)/i)).toBeTruthy();
    expect(screen.getByText(/\.zen-agent\/mcp\/\*\.toml/i)).toBeTruthy();
    expect(screen.getByText(/write_external/i)).toBeTruthy();
    expect(screen.getByText(/https:\/\/mcp\.github\.example/i)).toBeTruthy();

    // Check / Refresh succeeds and populates grants + summary
    fireEvent.click(screen.getByRole('button', { name: /Check \/ Refresh/i }));
    await waitFor(() => {
      expect(checkMcpServer).toHaveBeenCalledWith('github_remote');
      expect(screen.getByText(/Remote MCP probe succeeded/i)).toBeTruthy();
      expect(screen.getByText('mcp.github_remote.create_issue')).toBeTruthy();
    });

    // Second check gets 409 conflict and shows non-crashing conflict notice
    fireEvent.click(screen.getByRole('button', { name: /Check \/ Refresh/i }));
    await waitFor(() => {
      expect(screen.getByText(/409|in flight|conflict/i)).toBeTruthy();
    });

    // Revoke All Grants requires inline confirmation first
    fireEvent.click(screen.getByRole('button', { name: /Revoke All Grants/i }));
    expect(revokeMcpServerGrants).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Confirm Revoke All/i }));
    await waitFor(() => {
      expect(revokeMcpServerGrants).toHaveBeenCalledWith('github_remote');
    });

    // Restore a grant to test per-row single revoke
    currentGrants = [{ ...remoteGrant }];
    fireEvent.click(screen.getByRole('button', { name: /Inspect Grants/i }));
    await waitFor(() => {
      expect(screen.getByText('mcp.github_remote.create_issue')).toBeTruthy();
    });
    fireEvent.click(screen.getByRole('button', { name: /^Revoke$/i }));
    await waitFor(() => {
      expect(revokeMcpToolGrant).toHaveBeenCalledWith(
        'github_remote',
        'mcp.github_remote.create_issue'
      );
    });
  });

  it('clears stale grants and ignores out-of-order responses when switching servers quickly', async () => {
    let resolveA!: (val: { schema_version: 'zen.workbench/v1'; server_id: string; items: McpToolGrantItem[] }) => void;
    let resolveB!: (val: { schema_version: 'zen.workbench/v1'; server_id: string; items: McpToolGrantItem[] }) => void;

    const listMcpGrants = vi.fn((serverId: string) => {
      if (serverId === 'srv_a') {
        return new Promise((resolve) => {
          resolveA = resolve;
        });
      }
      return new Promise((resolve) => {
        resolveB = resolve;
      });
    });

    const mockClient = {
      listMcpServers: vi.fn().mockResolvedValue({
        schema_version: 'zen.workbench/v1',
        items: [
          { ...remoteServer, server_id: 'srv_a', display_name: 'Server A' },
          { ...remoteServer, server_id: 'srv_b', display_name: 'Server B' },
        ],
      }),
      listMcpGrants,
    } as unknown as WorkbenchClient;

    useWorkbenchStore.setState({
      client: mockClient,
      capabilities,
      reportError: vi.fn(),
    });

    render(<McpPanel />);
    await waitFor(() => {
      expect(screen.getByText('Server A')).toBeTruthy();
      expect(screen.getByText('Server B')).toBeTruthy();
    });

    const inspectButtons = screen.getAllByRole('button', { name: /Inspect Grants/i });
    fireEvent.click(inspectButtons[0]!);
    fireEvent.click(inspectButtons[1]!);

    // Resolve B first, then stale A arrives later
    resolveB({
      schema_version: 'zen.workbench/v1',
      server_id: 'srv_b',
      items: [{ ...remoteGrant, normalized_tool_name: 'mcp.srv_b.tool_b' }],
    });
    await waitFor(() => {
      expect(screen.getByText('mcp.srv_b.tool_b')).toBeTruthy();
    });

    resolveA({
      schema_version: 'zen.workbench/v1',
      server_id: 'srv_a',
      items: [{ ...remoteGrant, normalized_tool_name: 'mcp.srv_a.tool_a' }],
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.getByText('mcp.srv_b.tool_b')).toBeTruthy();
    expect(screen.queryByText('mcp.srv_a.tool_a')).toBeNull();
  });
});
