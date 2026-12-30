import { WORKBENCH_ERROR_SCHEMA_VERSION, type WorkbenchErrorEnvelope } from '../types/common.js';
import type { WorkbenchSseEvent } from '../types/events.js';
import {
  WorkbenchApiError,
  type EventStreamOptions,
  type WorkbenchCredentials,
  type WorkbenchRequestInit,
  type WorkbenchTransport,
} from './types.js';

const TAURI_INSTANCE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const TAURI_INSTANCE_URL_RE = /^tauri:\/\/instance\/([A-Za-z0-9_-]{1,64})$/;

const FORBIDDEN_CALLER_HEADERS = new Set(['authorization', 'host', 'origin', 'cookie']);

export type TauriInvokeFn = <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;

export interface TauriChannelLike<T> {
  onmessage: ((message: T) => void) | null;
}

export interface TauriWorkbenchFetchRequest {
  request_id: string;
  instance_id: string;
  method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  path: string;
  body?: unknown;
  headers?: Record<string, string>;
}

export interface TauriWorkbenchFetchResponse {
  status: number;
  body: unknown | null;
  raw_error_text?: string | null;
}

export interface TauriWorkbenchOpenSseRequest {
  stream_id: string;
  instance_id: string;
  path: string;
  last_event_id?: string;
}

export type TauriSseChannelMessage =
  | { kind: 'open' }
  | { kind: 'event'; event: WorkbenchSseEvent }
  | {
      kind: 'error';
      status: number;
      code: string;
      message: string;
      retryable: boolean;
    }
  | { kind: 'closed' };

export interface TauriIpcTransportOptions {
  invoke: TauriInvokeFn;
  createChannel: <T>() => TauriChannelLike<T>;
  onUnauthorized?: (instanceId: string) => void;
  onInstanceChange?: (prevInstanceId: string | null, nextInstanceId: string | null) => void;
  generateId?: () => string;
}

export function buildTauriInstanceBaseUrl(instanceId: string): string {
  if (!TAURI_INSTANCE_ID_RE.test(instanceId)) {
    throw new WorkbenchApiError(
      400,
      'workbench.invalid_instance',
      'Invalid Tauri workbench instance id',
      false
    );
  }
  return `tauri://instance/${instanceId}`;
}

export function parseTauriInstanceBaseUrl(baseUrl: string): string | null {
  const match = TAURI_INSTANCE_URL_RE.exec(baseUrl);
  return match?.[1] ?? null;
}

function isErrorEnvelope(value: unknown): value is WorkbenchErrorEnvelope {
  if (!value || typeof value !== 'object') return false;
  const obj = value as Record<string, unknown>;
  return (
    obj.schema_version === WORKBENCH_ERROR_SCHEMA_VERSION &&
    typeof obj.error === 'string' &&
    typeof obj.message === 'string' &&
    typeof obj.retryable === 'boolean'
  );
}

function defaultGenerateId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `req_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

function sanitizeCallerHeaders(
  headers?: Record<string, string>
): Record<string, string> | undefined {
  if (!headers) return undefined;
  const cleaned: Record<string, string> = {};
  let count = 0;
  for (const [key, value] of Object.entries(headers)) {
    if (FORBIDDEN_CALLER_HEADERS.has(key.trim().toLowerCase())) continue;
    cleaned[key] = value;
    count += 1;
  }
  return count > 0 ? cleaned : undefined;
}

function createAbortError(): Error {
  const err = new Error('The operation was aborted');
  err.name = 'AbortError';
  return err;
}

export class TauriIpcTransport implements WorkbenchTransport {
  readonly kind = 'tauri' as const;
  readonly supportsCrossPortInstances = true;

  readonly #invoke: TauriInvokeFn;
  readonly #createChannel: <T>() => TauriChannelLike<T>;
  readonly #onUnauthorized?: (instanceId: string) => void;
  readonly #onInstanceChange?: (prevInstanceId: string | null, nextInstanceId: string | null) => void;
  readonly #generateId: () => string;

  #activeInstanceId: string | null = null;
  #superseded = false;

  constructor(options: TauriIpcTransportOptions) {
    this.#invoke = options.invoke;
    this.#createChannel = options.createChannel;
    this.#onUnauthorized = options.onUnauthorized;
    this.#onInstanceChange = options.onInstanceChange;
    this.#generateId = options.generateId ?? defaultGenerateId;
  }

  get isSuperseded(): boolean {
    return this.#superseded;
  }

  markSuperseded(): void {
    this.#superseded = true;
  }

  getCredentials(): WorkbenchCredentials | null {
    if (!this.#activeInstanceId) return null;
    return {
      baseUrl: buildTauriInstanceBaseUrl(this.#activeInstanceId),
      bearerToken: '',
    };
  }

  setCredentials(creds: WorkbenchCredentials | null): void {
    if (this.#superseded) return;
    const nextId = creds === null ? null : parseTauriInstanceBaseUrl(creds.baseUrl);
    if (creds !== null && !nextId) {
      throw new WorkbenchApiError(
        400,
        'workbench.invalid_instance',
        'TauriIpcTransport requires tauri://instance/<id> baseUrl',
        false
      );
    }
    const prev = this.#activeInstanceId;
    this.#activeInstanceId = nextId;
    if (prev !== nextId) {
      this.#onInstanceChange?.(prev, nextId);
    }
  }

  #requireInstanceId(): string {
    if (!this.#activeInstanceId) {
      throw new WorkbenchApiError(
        401,
        'workbench.unauthenticated',
        'No active Tauri workbench instance selected',
        false
      );
    }
    return this.#activeInstanceId;
  }

  #handleUnauthorized(instanceId: string): void {
    if (this.#superseded) return;
    if (this.#activeInstanceId === instanceId) {
      this.#activeInstanceId = null;
    }
    this.#onUnauthorized?.(instanceId);
  }

  async #cancel(command: string, args: Record<string, string>): Promise<void> {
    if (this.#superseded) return;
    try {
      await this.#invoke(command, args);
    } catch {
      // Best effort: a disconnected sidecar must not block local cancellation.
    }
  }

  async fetchJson<T>(path: string, init?: WorkbenchRequestInit): Promise<T> {
    // Never let a stale continuation update the replacement workspace.
    if (this.#superseded) {
      return new Promise<T>(() => {});
    }
    if (init?.signal?.aborted) {
      throw createAbortError();
    }

    const instanceId = this.#requireInstanceId();
    const requestId = this.#generateId();
    const normalizedPath = path.startsWith('/') ? path : `/${path}`;
    const cleanedHeaders = sanitizeCallerHeaders(init?.headers);

    const request: TauriWorkbenchFetchRequest = {
      request_id: requestId,
      instance_id: instanceId,
      method: init?.method ?? 'GET',
      path: normalizedPath,
    };
    if (init?.body !== undefined) {
      request.body = init.body;
    }
    if (cleanedHeaders) {
      request.headers = cleanedHeaders;
    }

    const signal = init?.signal;
    let onAbort: (() => void) | undefined;
    const aborted = signal && new Promise<never>((_, reject) => {
      onAbort = () => {
        reject(createAbortError());
        void this.#cancel('workbench_abort_fetch', { requestId });
      };
      signal.addEventListener('abort', onAbort, { once: true });
    });

    let response: TauriWorkbenchFetchResponse;
    try {
      const pending = this.#invoke<TauriWorkbenchFetchResponse>('workbench_fetch', { request });
      response = await (aborted ? Promise.race([pending, aborted]) : pending);
    } catch (err) {
      if (this.#superseded) {
        return new Promise<T>(() => {});
      }
      if (signal?.aborted) {
        throw createAbortError();
      }
      if (err instanceof WorkbenchApiError) {
        throw err;
      }
      throw new WorkbenchApiError(
        503,
        'workbench.unavailable',
        err instanceof Error ? err.message : 'Tauri workbench IPC request failed',
        true
      );
    } finally {
      if (signal && onAbort) {
        signal.removeEventListener('abort', onAbort);
      }
    }

    if (this.#superseded) {
      return new Promise<T>(() => {});
    }
    if (signal?.aborted) {
      throw createAbortError();
    }

    if (response.status < 200 || response.status >= 300) {
      const apiError = isErrorEnvelope(response.body)
        ? WorkbenchApiError.fromEnvelope(response.status, response.body)
        : new WorkbenchApiError(
            response.status,
            response.status === 401 ? 'workbench.unauthenticated' : 'workbench.http_error',
            response.raw_error_text?.trim() || `Workbench request failed with HTTP ${response.status}`,
            response.status >= 500
          );

      if (response.status === 401 && apiError.code === 'workbench.unauthenticated') {
        this.#handleUnauthorized(instanceId);
      }
      throw apiError;
    }

    return (response.body === null || response.body === undefined ? {} : response.body) as T;
  }

  async openEventStream(_path: string, _options: EventStreamOptions): Promise<void> {
    throw new Error('Not implemented yet');
  }
}
