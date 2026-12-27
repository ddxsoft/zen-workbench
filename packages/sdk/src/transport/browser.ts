import { parseSseStream } from '../sse/parser.js';
import { WORKBENCH_ERROR_SCHEMA_VERSION, type WorkbenchErrorEnvelope } from '../types/common.js';
import {
  WorkbenchApiError,
  type EventStreamOptions,
  type WorkbenchCredentials,
  type WorkbenchRequestInit,
  type WorkbenchTransport,
  type WorkbenchTransportKind,
} from './types.js';

const BOOTSTRAP_HASH_RE = /^#zen_bootstrap=([0-9a-fA-F]{64})$/;

export interface BootstrapWindowLike {
  location: {
    hash: string;
    pathname: string;
    search: string;
  };
  history: {
    replaceState: (data: unknown, unused: string, url?: string | URL | null) => void;
  };
}

/**
 * Synchronously extracts `#zen_bootstrap=<64-hex>` from `window.location.hash`
 * and immediately strips the fragment via `history.replaceState`.
 * Never reads or writes `localStorage` or `sessionStorage`.
 */
export function extractBootstrapHashToken(win: BootstrapWindowLike): string | null {
  const match = BOOTSTRAP_HASH_RE.exec(win.location.hash);
  if (!match || !match[1]) {
    return null;
  }
  const token = match[1];
  const cleanUrl = `${win.location.pathname}${win.location.search}`;
  win.history.replaceState(null, '', cleanUrl);
  return token;
}

export interface BrowserFetchTransportOptions {
  kind: Exclude<WorkbenchTransportKind, 'tauri'>;
  fetchImpl?: typeof fetch;
  onUnauthorized?: () => void;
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

export class BrowserFetchTransport implements WorkbenchTransport {
  readonly kind: Exclude<WorkbenchTransportKind, 'tauri'>;
  readonly supportsCrossPortInstances: boolean;

  readonly #fetchImpl: typeof fetch;
  readonly #onUnauthorized?: () => void;
  #credentials: WorkbenchCredentials | null = null;

  constructor(options: BrowserFetchTransportOptions) {
    this.kind = options.kind;
    this.supportsCrossPortInstances = options.kind === 'browser-cors';
    this.#fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.#onUnauthorized = options.onUnauthorized;
  }

  getCredentials(): WorkbenchCredentials | null {
    return this.#credentials ? { ...this.#credentials } : null;
  }

  setCredentials(creds: WorkbenchCredentials | null): void {
    this.#credentials = creds ? { ...creds } : null;
  }

  #resolveUrl(path: string): { url: string; token: string } {
    if (!this.#credentials) {
      throw new WorkbenchApiError(
        401,
        'workbench.unauthenticated',
        'No active workbench credentials in memory',
        false
      );
    }
    const base = this.#credentials.baseUrl.replace(/\/+$/, '');
    const normalizedPath = path.startsWith('/') ? path : `/${path}`;
    return {
      url: `${base}${normalizedPath}`,
      token: this.#credentials.bearerToken,
    };
  }

  async #handleErrorResponse(response: Response): Promise<never> {
    let parsed: unknown = null;
    try {
      parsed = await response.json();
    } catch {
      parsed = null;
    }

    const apiError = isErrorEnvelope(parsed)
      ? WorkbenchApiError.fromEnvelope(response.status, parsed)
      : new WorkbenchApiError(
          response.status,
          response.status === 401 ? 'workbench.unauthenticated' : 'workbench.http_error',
          `Workbench request failed with HTTP ${response.status}`,
          response.status >= 500
        );

    if (response.status === 401 && apiError.code === 'workbench.unauthenticated') {
      this.#credentials = null;
      this.#onUnauthorized?.();
    }
    throw apiError;
  }

  async fetchJson<T>(path: string, init?: WorkbenchRequestInit): Promise<T> {
    const { url, token } = this.#resolveUrl(path);
    const headers: Record<string, string> = {
      Accept: 'application/json',
      Authorization: `Bearer ${token}`,
      ...(init?.headers ?? {}),
    };
    let body: string | undefined;
    if (init?.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(init.body);
    }
    const response = await this.#fetchImpl(url, {
      method: init?.method ?? 'GET',
      headers,
      body,
      signal: init?.signal,
    });
    if (!response.ok) {
      await this.#handleErrorResponse(response);
    }
    return (await response.json()) as T;
  }

  async openEventStream(path: string, options: EventStreamOptions): Promise<void> {
    const { url, token } = this.#resolveUrl(path);
    const headers: Record<string, string> = {
      Accept: 'text/event-stream',
      Authorization: `Bearer ${token}`,
    };
    if (options.lastEventId) {
      headers['Last-Event-ID'] = options.lastEventId;
    }
    try {
      const response = await this.#fetchImpl(url, {
        method: 'GET',
        headers,
        signal: options.signal,
      });
      if (!response.ok) {
        await this.#handleErrorResponse(response);
      }
      if (!response.body) {
        throw new WorkbenchApiError(503, 'workbench.unavailable', 'Empty SSE response body', true);
      }
      options.onOpen?.();
      await parseSseStream(response.body, options.onEvent);
    } catch (err) {
      if (options.signal.aborted) {
        return;
      }
      const apiErr =
        err instanceof WorkbenchApiError
          ? err
          : new WorkbenchApiError(
              503,
              'workbench.unavailable',
              err instanceof Error ? err.message : 'SSE connection error',
              true
            );
      options.onError(apiErr);
    }
  }
}
