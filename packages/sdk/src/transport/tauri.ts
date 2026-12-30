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

function defaultGenerateId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `req_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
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

  async fetchJson<T>(_path: string, _init?: WorkbenchRequestInit): Promise<T> {
    throw new Error('Not implemented yet');
  }

  async openEventStream(_path: string, _options: EventStreamOptions): Promise<void> {
    throw new Error('Not implemented yet');
  }
}
