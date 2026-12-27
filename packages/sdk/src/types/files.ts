import type { WORKBENCH_SCHEMA_VERSION } from './common.js';

export interface WorkspaceFileEntry {
  path: string;
  kind: 'file' | 'dir' | 'directory' | string;
  size_bytes?: number | null;
  modified_at?: string | null;
}

export interface FileListResponse {
  schema_version: typeof WORKBENCH_SCHEMA_VERSION;
  session_id: string;
  root_path: string;
  entries: WorkspaceFileEntry[];
  truncated: boolean;
}

export interface FileContentResponse {
  schema_version: typeof WORKBENCH_SCHEMA_VERSION;
  session_id: string;
  path: string;
  binary: boolean;
  total_bytes: number;
  offset_bytes: number;
  next_offset_bytes: number;
  eof: boolean;
  content: string | null;
  content_trust: string;
}

export interface FileSearchMatch {
  path: string;
  line_number: number;
  line_preview: string;
  line?: string;
}

export interface FileSearchResponse {
  schema_version: typeof WORKBENCH_SCHEMA_VERSION;
  session_id: string;
  query?: string;
  matches: FileSearchMatch[];
  truncated: boolean;
  content_trust?: string;
}
