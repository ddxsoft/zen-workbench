export const WORKBENCH_SCHEMA_VERSION = 'zen.workbench/v1' as const;
export const WORKBENCH_ERROR_SCHEMA_VERSION = 'zen.workbench.error/v1' as const;
export const WORKBENCH_EVENTS_SCHEMA_VERSION = 'zen.workbench.events/v1' as const;

export interface WorkbenchErrorEnvelope {
  schema_version: typeof WORKBENCH_ERROR_SCHEMA_VERSION;
  error: string;
  message: string;
  retryable: boolean;
}

export interface WorkbenchFeatureFlags {
  session_context_read?: boolean;
  fixed_program: boolean;
  execpolicy: boolean;
  output_artifacts: boolean;
  skill_stages: boolean;
  plan_mode: boolean;
  sse_events: boolean;
  shell_async: boolean;
  mcp_write: boolean;
  mcp_remote_write?: boolean;
  mcp_controls?: boolean;
  provider_control: boolean;
  workspace_files: boolean;
  memories: boolean;
  provider_config_write?: boolean;
  web_search_config?: boolean;
  zenkb_config?: boolean;
  skills_config_write?: boolean;
  mcp_config_write?: boolean;
}

export interface CapabilitiesResponse {
  schema_version: typeof WORKBENCH_SCHEMA_VERSION;
  edition: 'personal';
  workspace_id: string;
  listen_address: string;
  features: WorkbenchFeatureFlags;
  max_sse_connections: number;
}
