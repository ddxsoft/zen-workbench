import type { WORKBENCH_SCHEMA_VERSION } from './common.js';

export interface ProviderStatus {
  provider: string;
  active_model: string;
  active_profile_name?: string | null;
  base_url_redacted?: string | null;
  runtime_implementation: string;
  configured_model_count: number;
  latest_check_status?: string | null;
}

export interface ProviderStatusResponse {
  schema_version: typeof WORKBENCH_SCHEMA_VERSION;
  status: ProviderStatus;
}

export interface ProviderModelEntry {
  model: string;
  display_name: string;
  max_context_units?: number | null;
  supports_tools: boolean;
  supports_streaming: boolean;
}

export interface ProviderModelsResponse {
  schema_version: typeof WORKBENCH_SCHEMA_VERSION;
  active_model: string;
  models: ProviderModelEntry[];
}

export interface ProviderProfileSummary {
  profile_name: string;
  provider: string;
  active_model: string;
  base_url_redacted?: string | null;
  model_count: number;
  latest_check_status?: string | null;
}

export interface ProviderProfilesResponse {
  schema_version: typeof WORKBENCH_SCHEMA_VERSION;
  active_profile_name?: string | null;
  profiles: ProviderProfileSummary[];
}

export interface SwitchModelRequest {
  model: string;
}

export interface SwitchModelResponse {
  schema_version: typeof WORKBENCH_SCHEMA_VERSION;
  previous_model: string;
  status: ProviderStatus;
}

export interface SwitchProviderProfileRequest {
  profile_name: string;
}

export interface SwitchProviderProfileResponse {
  schema_version: typeof WORKBENCH_SCHEMA_VERSION;
  previous_profile_name?: string | null;
  status: ProviderStatus;
}
