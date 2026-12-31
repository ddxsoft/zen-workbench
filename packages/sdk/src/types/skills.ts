import type { WORKBENCH_SCHEMA_VERSION } from './common.js';

export interface SkillCatalogEntry {
  skill_name: string;
  display_name?: string | null;
  description?: string | null;
  package_version?: string | null;
  manifest_sha256?: string | null;
  stages: string[];
  exclusive_group?: string | null;
  availability?: unknown;
  is_attachable: boolean;
  runtime_state?: string | null;
}

export interface SkillCatalogResponse {
  schema_version: typeof WORKBENCH_SCHEMA_VERSION;
  workspace_id: string;
  items: SkillCatalogEntry[];
}

export interface AttachedSessionSkill {
  skill_name: string;
  content_identity_digest: string;
  proposal_id?: string | null;
  attached_by?: string | null;
  attached_at_unix_secs?: number;
}

export interface PendingSkillProposal {
  proposal_id: string;
  skill_name: string;
  status: string;
  content_identity_digest: string;
  created_at_unix_secs?: number;
  expires_at_unix_secs?: number;
  reason_codes?: string[];
}

export interface SessionSkillStateObject {
  session_id: string;
  revision: number;
  active_stage?: string | null;
  active: AttachedSessionSkill[];
  pending: PendingSkillProposal[];
  updated_at_unix_secs?: number;
}

export interface SessionSkillStateResponse extends SessionSkillStateObject {
  schema_version: typeof WORKBENCH_SCHEMA_VERSION;
}

export interface SessionSkillMutationResponse {
  schema_version: typeof WORKBENCH_SCHEMA_VERSION;
  session_id: string;
  state: SessionSkillStateObject;
  [key: string]: unknown;
}

export interface PrepareSkillRequest {
  skill_name: string;
}

export interface ConfirmSkillRequest {
  skill_name: string;
  proposal_id: string;
  expected_revision: number;
}

export interface SetSkillStageRequest {
  stage: string | null;
  expected_revision: number;
}

export interface SkillsConfigView {
  extra_dirs: string[];
  auto_refresh_catalog: boolean;
  default_workspace_skills: string[];
  allowed_roots?: string[];
}

export interface SkillsConfigResponse {
  schema_version: typeof WORKBENCH_SCHEMA_VERSION;
  revision: number;
  config: SkillsConfigView;
  hot_reloaded?: boolean;
}

export interface UpdateSkillsConfigRequest {
  expected_revision: number;
  extra_dirs?: string[];
  auto_refresh_catalog: boolean;
  default_workspace_skills?: string[];
}
