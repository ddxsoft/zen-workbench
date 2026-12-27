import type { WorkbenchErrorEnvelope } from '../types/common.js';
import type { WorkbenchSseEvent } from '../types/events.js';

export type WorkbenchTransportKind = 'browser-same-origin' | 'browser-cors' | 'tauri';

export interface WorkbenchCredentials {
  /** Must include the `/api/workbench/v1` prefix (e.g. `"/api/workbench/v1"` or `"http://127.0.0.1:43123/api/workbench/v1"`). */
  baseUrl: string;
  bearerToken: string;
}

export interface WorkbenchRequestInit {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  body?: unknown;
  signal?: AbortSignal;
  headers?: Record<string, string>;
}

export interface EventStreamOptions {
  lastEventId?: string;
  signal: AbortSignal;
  onOpen?: () => void;
  onEvent: (event: WorkbenchSseEvent) => void;
  onError: (error: WorkbenchApiError) => void;
}

export interface WorkbenchTransport {
  readonly kind: WorkbenchTransportKind;
  readonly supportsCrossPortInstances: boolean;
  getCredentials(): WorkbenchCredentials | null;
  setCredentials(creds: WorkbenchCredentials | null): void;
  fetchJson<T>(path: string, init?: WorkbenchRequestInit): Promise<T>;
  openEventStream(path: string, options: EventStreamOptions): Promise<void>;
}

export class WorkbenchApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryable: boolean;

  constructor(status: number, code: string, message: string, retryable: boolean) {
    super(message);
    this.name = 'WorkbenchApiError';
    this.status = status;
    this.code = code;
    this.retryable = retryable;
  }

  static fromEnvelope(status: number, envelope: WorkbenchErrorEnvelope): WorkbenchApiError {
    return new WorkbenchApiError(status, envelope.error, envelope.message, envelope.retryable);
  }
}
