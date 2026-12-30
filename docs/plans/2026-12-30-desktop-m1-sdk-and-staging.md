# Zen Workbench Desktop M1 (SDK TauriIpcTransport & Sidecar Staging) Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Deliver M1 of the Tauri v2 desktop architecture — zero-token-exposure `TauriIpcTransport` in `@zen-agent/workbench-sdk` with full Vitest contract coverage, plus cross-platform SHA-256-verified `scripts/stage-sidecar.mjs` with automated Node tests — without touching `packages/ui`, `apps/web`, or `zen-agent`.

**Architecture:** `TauriIpcTransport` implements `WorkbenchTransport` (`kind = 'tauri'`, `supportsCrossPortInstances = true`) via injected `invoke` and `createChannel` functions so `@zen-agent/workbench-sdk` stays free of `@tauri-apps/api` runtime dependencies. All workspace identity flows through opaque `tauri://instance/<id>` URIs (zero bearer tokens in JS), REST calls forward through `workbench_fetch` / `workbench_abort_fetch`, and SSE streams stay pending across a Tauri v2 `Channel` until `closed`, `error`, or `AbortSignal`. `scripts/stage-sidecar.mjs` decouples `zen-personal` binary acquisition (local build or GitHub Release) with fail-closed SHA-256 verification and `.staged-manifest.json` auditing.

**Tech Stack:** TypeScript 5.8 (`strict`, `verbatimModuleSyntax`, `noUncheckedIndexedAccess`, ESM `.js` specifiers), Vitest 3.1, Node.js 22+ built-ins (`node:fs`, `node:crypto`, `node:path`, `node:test`), pnpm 10 workspace.

**Authoritative Design Spec:** [2026-12-30-zen-workbench-desktop-tauri-design.md](../specs/2026-12-30-zen-workbench-desktop-tauri-design.md) (v1.1)

---

## 0. Milestone Index & Frozen M1↔M2 IPC Wire Contract

### Milestone Sequence
- **M1 (This Plan):** `packages/sdk` `TauriIpcTransport` + `scripts/stage-sidecar.mjs` + `.gitignore` / root scripts.
- **M2 (Next Plan):** `apps/desktop/src-tauri` Rust core (`discovery`, `profile`, `state`, `sidecar`, `sse`, `ipc`, `tray`, `capabilities`) + `cargo test`.
- **M3:** `apps/desktop/src` React thin shell (`DesktopApp`, `workspacePlugin`, `DesktopLoadingView`, `DesktopErrorView`) + Vitest regression tests (`packages/ui` diff = 0 lines).
- **M4:** Windows (NSIS + MSI) & macOS (DMG + APP) packaging, signing checks, and 11-item real-environment smoke acceptance.

### Frozen M1↔M2 Tauri IPC Wire Contract

To guarantee zero rework when implementing M2 Rust commands in `apps/desktop/src-tauri/src/ipc.rs`, top-level command argument keys follow Tauri v2 default `camelCase`, while serde struct fields use `snake_case`:

| Command | JS `invoke` Args | Rust Command Signature (M2) | Return Type |
| --- | --- | --- | --- |
| `workbench_fetch` | `{ request: TauriWorkbenchFetchRequest }` | `async fn workbench_fetch(request: WorkbenchFetchRequest, ...)` | `TauriWorkbenchFetchResponse` |
| `workbench_abort_fetch` | `{ requestId: string }` | `async fn workbench_abort_fetch(request_id: String, ...)` | `void` |
| `workbench_open_sse` | `{ request: TauriWorkbenchOpenSseRequest, onEvent: TauriChannelLike<TauriSseChannelMessage> }` | `async fn workbench_open_sse(request: WorkbenchOpenSseRequest, on_event: Channel<SseChannelMessage>, ...)` | `void` |
| `workbench_close_sse` | `{ streamId: string }` | `async fn workbench_close_sse(stream_id: String, ...)` | `void` |

```ts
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
```

---

### Task 1: `TauriIpcTransport` Instance URI Protocol, Zero-Token Invariants & Lifecycle Hooks

**Files:**
- Create: `packages/sdk/src/transport/tauri.ts`
- Modify: `packages/sdk/src/transport/index.ts`
- Create: `packages/sdk/tests/tauri_transport.test.ts`

**Step 1: Write the failing test**

Create `packages/sdk/tests/tauri_transport.test.ts`:

```ts
import { describe, expect, it, vi } from 'vitest';
import {
  TauriIpcTransport,
  WorkbenchApiError,
  buildTauriInstanceBaseUrl,
  parseTauriInstanceBaseUrl,
  type TauriChannelLike,
  type TauriInvokeFn,
  type TauriSseChannelMessage,
} from '../src/transport/index.js';

function createStubDeps() {
  const invoke = vi.fn<TauriInvokeFn>();
  const channels: Array<TauriChannelLike<TauriSseChannelMessage>> = [];
  const createChannel = vi.fn(<T>() => {
    const ch: TauriChannelLike<T> = { onmessage: null };
    channels.push(ch as unknown as TauriChannelLike<TauriSseChannelMessage>);
    return ch;
  });
  return { invoke, createChannel, channels };
}

describe('TauriIpcTransport credentials and lifecycle', () => {
  it('exposes kind=tauri and supportsCrossPortInstances=true', () => {
    const { invoke, createChannel } = createStubDeps();
    const transport = new TauriIpcTransport({ invoke, createChannel });

    expect(transport.kind).toBe('tauri');
    expect(transport.supportsCrossPortInstances).toBe(true);
    expect(transport.getCredentials()).toBeNull();
  });

  it('builds and parses opaque tauri://instance/<id> URIs and rejects invalid ones', () => {
    expect(buildTauriInstanceBaseUrl('ws_9f86d081884c7d65')).toBe(
      'tauri://instance/ws_9f86d081884c7d65'
    );
    expect(parseTauriInstanceBaseUrl('tauri://instance/ws_9f86d081884c7d65')).toBe(
      'ws_9f86d081884c7d65'
    );
    expect(() => buildTauriInstanceBaseUrl('../bad')).toThrow(WorkbenchApiError);
    for (const invalid of [
      '',
      '/api/workbench/v1',
      'http://127.0.0.1:43123/api/workbench/v1',
      'tauri://instance/',
      'tauri://instance/bad/slash',
      'tauri://instance/..',
      `tauri://instance/${'a'.repeat(65)}`,
    ]) {
      expect(parseTauriInstanceBaseUrl(invalid)).toBeNull();
    }
  });

  it('never retains bearerToken, fires onInstanceChange synchronously, and stops callbacks after markSuperseded', () => {
    const { invoke, createChannel } = createStubDeps();
    const changes: Array<[string | null, string | null]> = [];
    const transport = new TauriIpcTransport({
      invoke,
      createChannel,
      onInstanceChange: (prev, next) => changes.push([prev, next]),
    });

    transport.setCredentials({
      baseUrl: buildTauriInstanceBaseUrl('ws_alpha'),
      bearerToken: '0123456789abcdef'.repeat(4),
    });

    expect(transport.getCredentials()).toEqual({
      baseUrl: 'tauri://instance/ws_alpha',
      bearerToken: '',
    });
    expect(changes).toEqual([[null, 'ws_alpha']]);

    // Repeating same instance does not re-fire onInstanceChange
    transport.setCredentials({
      baseUrl: 'tauri://instance/ws_alpha',
      bearerToken: 'ignored',
    });
    expect(changes).toEqual([[null, 'ws_alpha']]);

    // Switching instance fires synchronously
    transport.setCredentials({
      baseUrl: 'tauri://instance/ws_beta',
      bearerToken: '',
    });
    expect(changes).toEqual([
      [null, 'ws_alpha'],
      ['ws_alpha', 'ws_beta'],
    ]);

    // Clearing credentials notifies with next=null
    transport.setCredentials(null);
    expect(transport.getCredentials()).toBeNull();
    expect(changes).toEqual([
      [null, 'ws_alpha'],
      ['ws_alpha', 'ws_beta'],
      ['ws_beta', null],
    ]);

    // Invalid baseUrl throws WorkbenchApiError(400)
    expect(() =>
      transport.setCredentials({
        baseUrl: 'http://127.0.0.1:43123/api/workbench/v1',
        bearerToken: '',
      })
    ).toThrow(WorkbenchApiError);

    // Superseded transport suppresses callbacks
    transport.markSuperseded();
    expect(transport.isSuperseded).toBe(true);
    transport.setCredentials({ baseUrl: 'tauri://instance/ws_gamma', bearerToken: '' });
    expect(changes).toHaveLength(3);
  });
});
```

**Step 2: Run test to verify it fails**

Run: `pnpm --filter @zen-agent/workbench-sdk test -- tests/tauri_transport.test.ts`
Expected: FAIL because `packages/sdk/src/transport/tauri.ts` and exports do not exist yet.

**Step 3: Write minimal implementation**

Create `packages/sdk/src/transport/tauri.ts`:

```ts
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
      `Invalid Tauri workbench instance id: ${instanceId}`,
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
    if (FORBIDDEN_CALLER_HEADERS.has(key.toLowerCase())) continue;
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
      baseUrl: `tauri://instance/${this.#activeInstanceId}`,
      bearerToken: '',
    };
  }

  setCredentials(creds: WorkbenchCredentials | null): void {
    if (this.#superseded) return;
    if (creds === null) {
      const prev = this.#activeInstanceId;
      this.#activeInstanceId = null;
      if (prev !== null) {
        this.#onInstanceChange?.(prev, null);
      }
      return;
    }

    const nextId = parseTauriInstanceBaseUrl(creds.baseUrl);
    if (!nextId) {
      throw new WorkbenchApiError(
        400,
        'workbench.invalid_instance',
        `TauriIpcTransport requires tauri://instance/<id> baseUrl, got: ${creds.baseUrl}`,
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

  protected _requireInstanceId(): string {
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

  protected _invoke(): TauriInvokeFn {
    return this.#invoke;
  }

  protected _createChannel(): <T>() => TauriChannelLike<T> {
    return this.#createChannel;
  }

  protected _generateId(): string {
    return this.#generateId();
  }

  protected _handleUnauthorized(instanceId: string): void {
    if (this.#superseded) return;
    if (this.#activeInstanceId === instanceId) {
      this.#activeInstanceId = null;
    }
    this.#onUnauthorized?.(instanceId);
  }
}

export { isErrorEnvelope, sanitizeCallerHeaders, createAbortError };
```

Update `packages/sdk/src/transport/index.ts`:

```ts
export * from './types.js';
export * from './browser.js';
export * from './tauri.js';
```

**Step 4: Run test to verify it passes**

Run: `pnpm --filter @zen-agent/workbench-sdk test -- tests/tauri_transport.test.ts`
Expected: PASS (3/3 tests).

**Step 5: Commit**

```bash
git add packages/sdk/src/transport/tauri.ts packages/sdk/src/transport/index.ts packages/sdk/tests/tauri_transport.test.ts
git commit -m "feat(sdk): scaffold TauriIpcTransport credentials and lifecycle hooks"
```

---

### Task 2: `TauriIpcTransport.fetchJson` (REST Forwarding, Error Mapping, AbortSignal & 47-Ops Parity)

**Files:**
- Modify: `packages/sdk/src/transport/tauri.ts`
- Modify: `packages/sdk/tests/tauri_transport.test.ts`

**Step 1: Write the failing tests**

Append a `describe('TauriIpcTransport.fetchJson', ...)` suite to `packages/sdk/tests/tauri_transport.test.ts`:

```ts
import { WorkbenchClient } from '../src/client.js';

describe('TauriIpcTransport.fetchJson', () => {
  it('forwards method, normalized path, query with .., body, and strips forbidden headers without sending any token', async () => {
    const { invoke, createChannel } = createStubDeps();
    invoke.mockResolvedValueOnce({
      status: 200,
      body: { schema_version: 'zen.workbench/v1', matches: [] },
    });

    const transport = new TauriIpcTransport({
      invoke,
      createChannel,
      generateId: () => 'req-fixed-1',
    });
    transport.setCredentials({
      baseUrl: 'tauri://instance/ws_1',
      bearerToken: 'should-never-be-sent',
    });

    const res = await transport.fetchJson<{ matches: unknown[] }>(
      'sessions/s1/files/search?q=..&limit=10',
      {
        method: 'GET',
        headers: {
          Authorization: 'Bearer forged',
          Origin: 'https://evil.example',
          Host: 'evil.example',
          Cookie: 'a=b',
          'X-Client-Trace': 'trace-1',
        },
      }
    );

    expect(res.matches).toEqual([]);
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith('workbench_fetch', {
      request: {
        request_id: 'req-fixed-1',
        instance_id: 'ws_1',
        method: 'GET',
        path: '/sessions/s1/files/search?q=..&limit=10',
        headers: { 'X-Client-Trace': 'trace-1' },
      },
    });
    const serialized = JSON.stringify(invoke.mock.calls);
    expect(serialized).not.toContain('should-never-be-sent');
    expect(serialized).not.toContain('forged');
  });

  it('maps zen.workbench.error/v1 envelopes, invokes onUnauthorized on 401, and handles 204 null bodies', async () => {
    const { invoke, createChannel } = createStubDeps();
    const onUnauthorized = vi.fn();
    invoke
      .mockResolvedValueOnce({ status: 204, body: null })
      .mockResolvedValueOnce({
        status: 409,
        body: {
          schema_version: 'zen.workbench.error/v1',
          error: 'workbench.conflict',
          message: 'stale revision',
          retryable: false,
        },
      })
      .mockResolvedValueOnce({
        status: 401,
        body: {
          schema_version: 'zen.workbench.error/v1',
          error: 'workbench.unauthenticated',
          message: 'token rotated',
          retryable: false,
        },
      });

    const transport = new TauriIpcTransport({ invoke, createChannel, onUnauthorized });
    transport.setCredentials({ baseUrl: 'tauri://instance/ws_1', bearerToken: '' });

    const emptyRes = await transport.fetchJson<Record<string, unknown>>('/sessions/s1/interrupt', {
      method: 'POST',
      body: {},
    });
    expect(emptyRes).toEqual({});

    await expect(transport.fetchJson('/approvals/a1/respond', { method: 'POST', body: {} })).rejects.toMatchObject({
      status: 409,
      code: 'workbench.conflict',
      message: 'stale revision',
      retryable: false,
    });

    await expect(transport.fetchJson('/sessions')).rejects.toMatchObject({
      status: 401,
      code: 'workbench.unauthenticated',
    });
    expect(onUnauthorized).toHaveBeenCalledWith('ws_1');
    expect(transport.getCredentials()).toBeNull();
  });

  it('maps IPC failures to retryable 503 WorkbenchApiError and enforces AbortSignal cancellation', async () => {
    const { invoke, createChannel } = createStubDeps();
    const transport = new TauriIpcTransport({
      invoke,
      createChannel,
      generateId: () => 'req-abort-1',
    });
    transport.setCredentials({ baseUrl: 'tauri://instance/ws_1', bearerToken: '' });

    // Pre-aborted signal never invokes IPC
    const alreadyAborted = new AbortController();
    alreadyAborted.abort();
    await expect(
      transport.fetchJson('/capabilities', { signal: alreadyAborted.signal })
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(invoke).not.toHaveBeenCalled();

    // Mid-flight abort invokes workbench_abort_fetch
    let resolveFetch!: (val: unknown) => void;
    invoke.mockImplementation((cmd) => {
      if (cmd === 'workbench_fetch') {
        return new Promise((resolve) => {
          resolveFetch = resolve;
        });
      }
      return Promise.resolve(undefined);
    });

    const controller = new AbortController();
    const pending = transport.fetchJson('/capabilities', { signal: controller.signal });
    controller.abort();
    resolveFetch({ status: 200, body: { ok: true } });

    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(invoke).toHaveBeenCalledWith('workbench_abort_fetch', { requestId: 'req-abort-1' });

    // Invoke rejection maps to 503 workbench.unavailable
    invoke.mockRejectedValueOnce(new Error('sidecar crashed'));
    await expect(transport.fetchJson('/capabilities')).rejects.toMatchObject({
      status: 503,
      code: 'workbench.unavailable',
      message: 'sidecar crashed',
      retryable: true,
    });
  });

  it('supports WorkbenchClient operations end-to-end and never issues IPC after markSuperseded', async () => {
    const { invoke, createChannel } = createStubDeps();
    invoke.mockResolvedValue({ status: 200, body: { schema_version: 'zen.workbench/v1' } });

    const transport = new TauriIpcTransport({ invoke, createChannel });
    transport.setCredentials({ baseUrl: 'tauri://instance/ws_prod', bearerToken: '' });
    const client = new WorkbenchClient(transport);

    await client.getCapabilities();
    await client.createSession({ title: 'Desktop' });
    await client.checkMcpServer('github_remote');
    await client.revokeMcpToolGrant('github_remote', 'mcp.github_remote.create/issue');
    await client.switchProviderModel({ model: 'gpt-4.1' });

    expect(invoke).toHaveBeenCalledTimes(5);
    expect(invoke.mock.calls[3]?.[1]).toMatchObject({
      request: {
        instance_id: 'ws_prod',
        method: 'DELETE',
        path: '/mcp/servers/github_remote/grants/mcp.github_remote.create%2Fissue',
      },
    });

    // After markSuperseded, fetchJson does not invoke IPC and stays unsettled (dropped on GC)
    transport.markSuperseded();
    let settled = false;
    void transport.fetchJson('/capabilities').then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      }
    );
    await Promise.resolve();
    expect(invoke).toHaveBeenCalledTimes(5);
    expect(settled).toBe(false);
  });
});
```

**Step 2: Run test to verify it fails**

Run: `pnpm --filter @zen-agent/workbench-sdk test -- tests/tauri_transport.test.ts`
Expected: FAIL with `Not implemented yet`.

**Step 3: Implement `fetchJson` cleanly in `packages/sdk/src/transport/tauri.ts`**

Replace the stub `fetchJson` method (and remove temporary `protected` helpers if private fields are used directly inside the class):

```ts
  async fetchJson<T>(path: string, init?: WorkbenchRequestInit): Promise<T> {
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
    let onAbort: (() => void) | null = null;
    if (signal) {
      onAbort = () => {
        void this.#invoke('workbench_abort_fetch', { requestId }).catch(() => {});
      };
      signal.addEventListener('abort', onAbort, { once: true });
    }

    let response: TauriWorkbenchFetchResponse;
    try {
      response = await this.#invoke<TauriWorkbenchFetchResponse>('workbench_fetch', { request });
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
```

**Step 4: Run test to verify it passes**

Run: `pnpm --filter @zen-agent/workbench-sdk test -- tests/tauri_transport.test.ts`
Expected: PASS (7/7 tests).

**Step 5: Commit**

```bash
git add packages/sdk/src/transport/tauri.ts packages/sdk/tests/tauri_transport.test.ts
git commit -m "feat(sdk): implement TauriIpcTransport.fetchJson with abort and error parity"
```

---

### Task 3: `TauriIpcTransport.openEventStream` (Pending Channel Contract, Early Abort & `connectSessionEventStream` Integration)

**Files:**
- Modify: `packages/sdk/src/transport/tauri.ts`
- Modify: `packages/sdk/tests/tauri_transport.test.ts`

**Step 1: Write the failing tests**

Append `describe('TauriIpcTransport.openEventStream', ...)` to `packages/sdk/tests/tauri_transport.test.ts`:

```ts
import { connectSessionEventStream } from '../src/sse/reducer.js';
import type { WorkbenchSseEvent } from '../src/types/events.js';

describe('TauriIpcTransport.openEventStream', () => {
  it('stays pending after invoke resolves until channel closes, delivering open and events including WatchCursorOutOfRange', async () => {
    const { invoke, createChannel, channels } = createStubDeps();
    invoke.mockResolvedValue(undefined);

    const transport = new TauriIpcTransport({
      invoke,
      createChannel,
      generateId: () => 'sse-1',
    });
    transport.setCredentials({ baseUrl: 'tauri://instance/ws_1', bearerToken: '' });

    const controller = new AbortController();
    const onOpen = vi.fn();
    const events: WorkbenchSseEvent[] = [];
    const onError = vi.fn();

    let settled = false;
    const streamPromise = transport
      .openEventStream('/sessions/s1/events', {
        lastEventId: '42',
        signal: controller.signal,
        onOpen,
        onEvent: (ev) => events.push(ev),
        onError,
      })
      .then(() => {
        settled = true;
      });

    // Wait a couple of microtasks — openEventStream MUST remain pending!
    await Promise.resolve();
    await Promise.resolve();
    expect(settled).toBe(false);
    expect(invoke).toHaveBeenCalledWith('workbench_open_sse', {
      request: {
        stream_id: 'sse-1',
        instance_id: 'ws_1',
        path: '/sessions/s1/events',
        last_event_id: '42',
      },
      onEvent: channels[0],
    });

    channels[0]?.onmessage?.({ kind: 'open' });
    expect(onOpen).toHaveBeenCalledTimes(1);

    channels[0]?.onmessage?.({
      kind: 'event',
      event: {
        schema_version: 'zen.workbench.events/v1',
        session_id: 's1',
        sequence_no: 43,
        event_type: 'TurnDelta',
        payload: { text: 'hello' },
        recorded_at: '2026-12-30T10:00:00Z',
      },
    });
    channels[0]?.onmessage?.({
      kind: 'event',
      event: {
        schema_version: 'zen.workbench.events/v1',
        session_id: '',
        sequence_no: 0,
        event_type: 'WatchCursorOutOfRange',
        payload: {},
        recorded_at: '',
      },
    });
    expect(events).toHaveLength(2);
    expect(events[1]?.event_type).toBe('WatchCursorOutOfRange');
    expect(settled).toBe(false);

    channels[0]?.onmessage?.({ kind: 'closed' });
    await streamPromise;
    expect(settled).toBe(true);
    expect(onError).not.toHaveBeenCalled();
  });

  it('calls workbench_close_sse on abort (including abort before invoke settles) without firing onError', async () => {
    const { invoke, createChannel } = createStubDeps();
    let resolveOpen!: () => void;
    invoke.mockImplementation((cmd) => {
      if (cmd === 'workbench_open_sse') {
        return new Promise<void>((resolve) => {
          resolveOpen = resolve;
        });
      }
      return Promise.resolve(undefined);
    });

    const transport = new TauriIpcTransport({
      invoke,
      createChannel,
      generateId: () => 'sse-early-abort',
    });
    transport.setCredentials({ baseUrl: 'tauri://instance/ws_1', bearerToken: '' });

    const controller = new AbortController();
    const onError = vi.fn();
    const streamPromise = transport.openEventStream('/sessions/s1/events', {
      signal: controller.signal,
      onEvent: () => {},
      onError,
    });

    // Abort BEFORE workbench_open_sse invoke resolves
    controller.abort();
    await streamPromise;
    resolveOpen();
    await Promise.resolve();

    expect(invoke).toHaveBeenCalledWith('workbench_close_sse', { streamId: 'sse-early-abort' });
    expect(onError).not.toHaveBeenCalled();
  });

  it('propagates channel errors and triggers onUnauthorized on 401 workbench.unauthenticated', async () => {
    const { invoke, createChannel, channels } = createStubDeps();
    invoke.mockResolvedValue(undefined);
    const onUnauthorized = vi.fn();

    const transport = new TauriIpcTransport({
      invoke,
      createChannel,
      onUnauthorized,
      generateId: () => 'sse-401',
    });
    transport.setCredentials({ baseUrl: 'tauri://instance/ws_1', bearerToken: '' });

    const controller = new AbortController();
    const errors: WorkbenchApiError[] = [];
    const p = transport.openEventStream('/sessions/s1/events', {
      signal: controller.signal,
      onEvent: () => {},
      onError: (err) => errors.push(err),
    });

    channels[0]?.onmessage?.({
      kind: 'error',
      status: 401,
      code: 'workbench.unauthenticated',
      message: 'expired',
      retryable: false,
    });
    await p;

    expect(errors).toHaveLength(1);
    expect(errors[0]).toBeInstanceOf(WorkbenchApiError);
    expect(errors[0]?.status).toBe(401);
    expect(onUnauthorized).toHaveBeenCalledWith('ws_1');
  });

  it('integrates with connectSessionEventStream without triggering reconnect storms while open', async () => {
    const { invoke, createChannel, channels } = createStubDeps();
    invoke.mockResolvedValue(undefined);

    let seq = 0;
    const transport = new TauriIpcTransport({
      invoke,
      createChannel,
      generateId: () => `sse-conn-${++seq}`,
    });
    transport.setCredentials({ baseUrl: 'tauri://instance/ws_1', bearerToken: '' });

    const controller = new AbortController();
    const statuses: string[] = [];
    const received: WorkbenchSseEvent[] = [];

    const loop = connectSessionEventStream({
      transport,
      sessionId: 'sess-1',
      signal: controller.signal,
      onStatusChange: (s) => statuses.push(s),
      onEvent: (ev) => received.push(ev),
    });

    await Promise.resolve();
    channels[0]?.onmessage?.({ kind: 'open' });
    channels[0]?.onmessage?.({
      kind: 'event',
      event: {
        schema_version: 'zen.workbench.events/v1',
        session_id: 'sess-1',
        sequence_no: 7,
        event_type: 'TurnDelta',
        payload: { text: 'ok' },
        recorded_at: '2026-12-30T10:00:00Z',
      },
    });

    // Give microtasks a turn — must still be only 1 openEventStream call (no reconnect storm!)
    await Promise.resolve();
    await Promise.resolve();
    expect(channels).toHaveLength(1);
    expect(received).toHaveLength(1);

    controller.abort();
    await loop;

    expect(invoke).toHaveBeenCalledWith('workbench_close_sse', { streamId: 'sse-conn-1' });
    expect(statuses.at(-1)).toBe('closed');
  });
});
```

**Step 2: Run test to verify it fails**

Run: `pnpm --filter @zen-agent/workbench-sdk test -- tests/tauri_transport.test.ts`
Expected: FAIL with `Not implemented yet`.

**Step 3: Implement `openEventStream` in `packages/sdk/src/transport/tauri.ts`**

Replace the stub `openEventStream`:

```ts
  async openEventStream(path: string, options: EventStreamOptions): Promise<void> {
    if (this.#superseded || options.signal.aborted) {
      return;
    }

    let instanceId: string;
    try {
      instanceId = this.#requireInstanceId();
    } catch (err) {
      const apiErr =
        err instanceof WorkbenchApiError
          ? err
          : new WorkbenchApiError(401, 'workbench.unauthenticated', 'Missing active instance', false);
      options.onError(apiErr);
      return;
    }

    const streamId = this.#generateId();
    const normalizedPath = path.startsWith('/') ? path : `/${path}`;
    const channel = this.#createChannel<TauriSseChannelMessage>();

    const request: TauriWorkbenchOpenSseRequest = {
      stream_id: streamId,
      instance_id: instanceId,
      path: normalizedPath,
    };
    if (options.lastEventId) {
      request.last_event_id = options.lastEventId;
    }

    await new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        channel.onmessage = null;
        options.signal.removeEventListener('abort', onAbort);
        resolve();
      };

      const onAbort = () => {
        void this.#invoke('workbench_close_sse', { streamId }).catch(() => {});
        finish();
      };

      options.signal.addEventListener('abort', onAbort, { once: true });

      channel.onmessage = (msg) => {
        if (settled || this.#superseded || options.signal.aborted) {
          finish();
          return;
        }
        switch (msg.kind) {
          case 'open':
            options.onOpen?.();
            break;
          case 'event':
            options.onEvent(msg.event);
            break;
          case 'error': {
            const apiErr = new WorkbenchApiError(
              msg.status,
              msg.code,
              msg.message,
              msg.retryable
            );
            if (msg.status === 401 && msg.code === 'workbench.unauthenticated') {
              this.#handleUnauthorized(instanceId);
            }
            options.onError(apiErr);
            finish();
            break;
          }
          case 'closed':
            finish();
            break;
        }
      };

      void this.#invoke('workbench_open_sse', { request, onEvent: channel }).catch((err) => {
        if (settled || this.#superseded || options.signal.aborted) {
          finish();
          return;
        }
        const apiErr =
          err instanceof WorkbenchApiError
            ? err
            : new WorkbenchApiError(
                503,
                'workbench.unavailable',
                err instanceof Error ? err.message : 'Tauri SSE IPC connection error',
                true
              );
        options.onError(apiErr);
        finish();
      });
    });
  }
```

**Step 4: Run tests and typecheck**

Run: `pnpm --filter @zen-agent/workbench-sdk typecheck && pnpm --filter @zen-agent/workbench-sdk test`
Expected: PASS (all existing SDK tests + all new `tauri_transport.test.ts` tests green, zero TS errors).

**Step 5: Commit**

```bash
git add packages/sdk/src/transport/tauri.ts packages/sdk/tests/tauri_transport.test.ts
git commit -m "feat(sdk): implement TauriIpcTransport.openEventStream with pending Channel contract"
```

---

### Task 4: `scripts/stage-sidecar.mjs` (Local + Release Staging, SHA-256 Verification & `--verify`)

**Files:**
- Create: `scripts/stage-sidecar.mjs`
- Create: `scripts/stage-sidecar.test.mjs`
- Modify: `.gitignore`
- Modify: `package.json`

**Step 1: Write the failing tests**

Create `scripts/stage-sidecar.test.mjs`:

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  computeFileSha256,
  parseSha256Sums,
  resolveHostTargetTriple,
  sidecarFilenameForTarget,
  stageLocalSidecar,
  verifyStagedSidecar,
} from './stage-sidecar.mjs';

test('resolves supported target triples and platform sidecar filenames', () => {
  assert.equal(resolveHostTargetTriple('win32', 'x64'), 'x86_64-pc-windows-msvc');
  assert.equal(resolveHostTargetTriple('win32', 'arm64'), 'aarch64-pc-windows-msvc');
  assert.equal(resolveHostTargetTriple('darwin', 'arm64'), 'aarch64-apple-darwin');
  assert.equal(resolveHostTargetTriple('darwin', 'x64'), 'x86_64-apple-darwin');
  assert.throws(() => resolveHostTargetTriple('freebsd', 'x64'));

  assert.equal(
    sidecarFilenameForTarget('x86_64-pc-windows-msvc'),
    'zen-personal-x86_64-pc-windows-msvc.exe'
  );
  assert.equal(
    sidecarFilenameForTarget('aarch64-apple-darwin'),
    'zen-personal-aarch64-apple-darwin'
  );
});

test('parses SHA256SUMS.txt accurately and rejects malformed entries', () => {
  const digestA = 'a'.repeat(64);
  const digestB = 'b'.repeat(64);
  const parsed = parseSha256Sums(
    `${digestA}  zen-personal-x86_64-pc-windows-msvc.exe\n` +
      `${digestB} *zen-personal-aarch64-apple-darwin\n` +
      `# comment\n\n`
  );
  assert.equal(parsed.get('zen-personal-x86_64-pc-windows-msvc.exe'), digestA);
  assert.equal(parsed.get('zen-personal-aarch64-apple-darwin'), digestB);
  assert.throws(() => parseSha256Sums('not-a-valid-line'));
});

test('stages local sidecar atomically, writes manifest, and fails closed on tampering during verify', () => {
  const root = mkdtempSync(join(tmpdir(), 'zen-stage-test-'));
  try {
    const fakeBinDir = join(root, 'src-bin');
    const outDir = join(root, 'out-binaries');
    mkdirSync(fakeBinDir, { recursive: true });
    const srcBin = join(fakeBinDir, 'zen-personal.exe');
    const payload = Buffer.from('fake-zen-personal-binary-v0.34.0');
    writeFileSync(srcBin, payload);

    const expectedSha = createHash('sha256').update(payload).digest('hex');
    const manifest = stageLocalSidecar({
      binPath: srcBin,
      target: 'x86_64-pc-windows-msvc',
      outDir,
      version: '0.34.0-local',
    });

    assert.equal(manifest.binary_sha256, expectedSha);
    assert.equal(manifest.binary_filename, 'zen-personal-x86_64-pc-windows-msvc.exe');
    assert.equal(computeFileSha256(join(outDir, manifest.binary_filename)), expectedSha);

    // Verify succeeds when intact
    const verified = verifyStagedSidecar({ outDir, target: 'x86_64-pc-windows-msvc' });
    assert.equal(verified.binary_sha256, expectedSha);

    // Verify fails closed on target mismatch
    assert.throws(
      () => verifyStagedSidecar({ outDir, target: 'aarch64-apple-darwin' }),
      /target mismatch/i
    );

    // Verify fails closed on tampered binary
    writeFileSync(join(outDir, manifest.binary_filename), Buffer.from('tampered!'));
    assert.throws(
      () => verifyStagedSidecar({ outDir, target: 'x86_64-pc-windows-msvc' }),
      /SHA-256 mismatch/i
    );

    // Manifest JSON remained valid
    const rawManifest = JSON.parse(readFileSync(join(outDir, '.staged-manifest.json'), 'utf8'));
    assert.equal(rawManifest.version, '0.34.0-local');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
```

**Step 2: Run test to verify it fails**

Run: `node --test scripts/stage-sidecar.test.mjs`
Expected: FAIL because `scripts/stage-sidecar.mjs` does not exist yet.

**Step 3: Write `scripts/stage-sidecar.mjs` and update `.gitignore` & `package.json`**

Create `scripts/stage-sidecar.mjs` implementing:
- `SUPPORTED_TARGETS`: `x86_64-pc-windows-msvc`, `aarch64-pc-windows-msvc`, `aarch64-apple-darwin`, `x86_64-apple-darwin`
- `resolveHostTargetTriple(platform, arch)`
- `sidecarFilenameForTarget(target)`
- `computeFileSha256(filePath)`
- `parseSha256Sums(text)` (strict 64-hex + filename parser, rejects malformed non-comment lines)
- `stageLocalSidecar({ binPath, zenAgentDir, target, outDir, version })`:
  - Resolves `binPath` or `<zenAgentDir>/target/release/zen-personal[.exe]`
  - Verifies source file exists and is non-empty
  - Writes to `.tmp.<pid>` -> verifies SHA-256 -> renames atomically into `<outDir>/<binary_filename>`
  - Applies `chmodSync(dest, 0o755)` on non-Windows targets
  - Writes `<outDir>/.staged-manifest.json` atomically (`schema_version: 'zen.desktop.staged-sidecar/v1'`, `source`, `version`, `target`, `binary_filename`, `binary_sha256`, `staged_at`)
- `stageReleaseSidecar({ repo, version, target, outDir, checksumsFile, token })`:
  - Downloads `SHA256SUMS.txt` (or reads `--checksums-file`) + target binary asset `zen-personal-<target>[.exe]` from GitHub Release (`https://github.com/<repo>/releases/download/<version>/<asset>`)
  - Computes SHA-256 on temp file and compares strictly against `SHA256SUMS.txt`; on mismatch, deletes temp file and throws (fail-closed)
  - Atomically moves verified binary into `<outDir>/<binary_filename>`, sets `0o755` on Unix, and writes `.staged-manifest.json`
- `verifyStagedSidecar({ outDir, target })`:
  - Reads `.staged-manifest.json`, validates `schema_version`, verifies `manifest.target === target`, checks disk file exists and `computeFileSha256(binPath) === manifest.binary_sha256`
- CLI entry guarded by `isMainModule` supporting `--source local|release`, `--verify`, `--target`, `--zen-agent-dir`, `--bin`, `--repo`, `--version`, `--checksums-file`, `--out-dir` (default `apps/desktop/src-tauri/binaries`).

Update `.gitignore`:
```gitignore
node_modules/
dist/
coverage/
playwright-report/
test-results/
.vite/
*.tsbuildinfo
.env
.env.*
apps/desktop/src-tauri/binaries/
apps/desktop/src-tauri/target/
```

Update root `package.json` `scripts`:
```json
  "scripts": {
    "check:contract": "node scripts/check-contract.mjs",
    "stage:sidecar": "node scripts/stage-sidecar.mjs",
    "typecheck": "pnpm -r typecheck",
    "test": "pnpm -r test",
    "test:scripts": "node --test scripts/*.test.mjs",
    "build": "pnpm --filter @zen-agent/workbench-web build"
  }
```

**Step 4: Run tests to verify they pass**

Run: `node --test scripts/stage-sidecar.test.mjs`
Expected: PASS (3/3 tests).

**Step 5: Commit**

```bash
git add scripts/stage-sidecar.mjs scripts/stage-sidecar.test.mjs .gitignore package.json
git commit -m "feat(scripts): add SHA-256 verified stage-sidecar script and tests"
```

---

### Task 5: M1 Full Verification & Red-Line Audit

**Files:**
- Verify only (no code changes unless a check fails)

**Step 1: Run full repository verification commands**

Run:
```bash
pnpm check:contract && pnpm typecheck && pnpm test && pnpm test:scripts
```
Expected:
- `check:contract`: `Contract OK: 45 paths / 47 operations`
- `typecheck`: all packages exit 0
- `test`: `@zen-agent/workbench-sdk`, `@zen-agent/workbench-ui`, `@zen-agent/workbench-web` all green
- `test:scripts`: `scripts/stage-sidecar.test.mjs` all green

**Step 2: Verify zero-modification red lines (`packages/ui`, `apps/web`)**

Run:
```bash
git diff --stat d937413..HEAD -- packages/ui apps/web
```
Expected: empty output (0 lines touched in `packages/ui` and `apps/web`).

**Step 3: Review git log and working tree**

Run:
```bash
git status && git log -n 6 --oneline
```
Expected: clean working tree with focused, atomic M1 commits.
