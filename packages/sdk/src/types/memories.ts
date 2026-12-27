import type { WORKBENCH_SCHEMA_VERSION } from './common.js';

export interface MemoryItem {
  memory_id: string;
  workspace_id: string;
  scope: string;
  session_id?: string | null;
  title: string;
  content: string;
  authority_level?: string | null;
  external_scope?: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface MemoryListResponse {
  schema_version: typeof WORKBENCH_SCHEMA_VERSION;
  items: MemoryItem[];
  truncated: boolean;
}

export interface RememberMemoryRequest {
  scope: string;
  workspace_id?: string | null;
  session_id?: string | null;
  title: string;
  content: string;
  authority_level?: string | null;
  external_scope?: string | null;
}

export interface MemoryItemResponse {
  schema_version: typeof WORKBENCH_SCHEMA_VERSION;
  item: MemoryItem;
}

export interface RecallMemoriesRequest {
  query_text: string;
  workspace_id?: string | null;
  session_id?: string | null;
  scopes?: string[] | null;
  external_scope?: string | null;
  limit?: number | null;
  min_score?: number | null;
  char_budget?: number | null;
}

export interface RecallMemoryCitation {
  memory_id?: string;
  title?: string;
  scope?: string;
  authority_level?: string | null;
  external_scope?: string | null;
  score?: number;
  [key: string]: unknown;
}

export interface RecallMemoriesResponse {
  schema_version: typeof WORKBENCH_SCHEMA_VERSION;
  state: string;
  reason?: string | null;
  summary?: string | null;
  citations: RecallMemoryCitation[];
  [key: string]: unknown;
}
