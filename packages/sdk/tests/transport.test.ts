import { describe, expect, it, vi } from 'vitest';
import {
  BrowserFetchTransport,
  WorkbenchApiError,
  extractBootstrapHashToken,
} from '../src/transport/index.js';

const VALID_TOKEN = '0123456789abcdef'.repeat(4);

describe('extractBootstrapHashToken', () => {
  it('extracts 64-hex #zen_bootstrap token, calls history.replaceState immediately, and never touches web storage', () => {
    const replaceState = vi.fn();
    const localStorageSet = vi.fn();
    const sessionStorageSet = vi.fn();

    const fakeWindow = {
      location: {
        hash: `#zen_bootstrap=${VALID_TOKEN}`,
        pathname: '/sessions/123',
        search: '?view=chat',
      },
      history: { replaceState },
      localStorage: { setItem: localStorageSet },
      sessionStorage: { setItem: sessionStorageSet },
    };

    const token = extractBootstrapHashToken(fakeWindow);
    expect(token).toBe(VALID_TOKEN);
    expect(replaceState).toHaveBeenCalledTimes(1);
    expect(replaceState).toHaveBeenCalledWith(null, '', '/sessions/123?view=chat');
    expect(localStorageSet).not.toHaveBeenCalled();
    expect(sessionStorageSet).not.toHaveBeenCalled();
  });

  it('ignores malformed or non-64-hex hashes without replacing state', () => {
    const replaceState = vi.fn();
    for (const hash of ['', '#other=123', '#zen_bootstrap=short', `#zen_bootstrap=${'z'.repeat(64)}`]) {
      const token = extractBootstrapHashToken({
        location: { hash, pathname: '/', search: '' },
        history: { replaceState },
      });
      expect(token).toBeNull();
    }
    expect(replaceState).not.toHaveBeenCalled();
  });
});

describe('BrowserFetchTransport', () => {
  it('sets supportsCrossPortInstances=false in same-origin mode and true in cors mode', () => {
    const sameOrigin = new BrowserFetchTransport({ kind: 'browser-same-origin' });
    expect(sameOrigin.supportsCrossPortInstances).toBe(false);

    const cors = new BrowserFetchTransport({ kind: 'browser-cors' });
    expect(cors.supportsCrossPortInstances).toBe(true);
  });

  it('attaches Bearer token, maps zen.workbench.error/v1, and wipes credentials on 401 workbench.unauthenticated', async () => {
    const calls: Array<{ url: string; headers: Headers }> = [];
    const onUnauthorized = vi.fn();
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      calls.push({ url: String(input), headers });
      if (calls.length === 1) {
        return new Response(JSON.stringify({ schema_version: 'zen.workbench/v1', ok: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(
        JSON.stringify({
          schema_version: 'zen.workbench.error/v1',
          error: 'workbench.unauthenticated',
          message: 'missing or invalid workbench bearer token',
          retryable: false,
        }),
        { status: 401, headers: { 'content-type': 'application/json' } }
      );
    });

    const transport = new BrowserFetchTransport({
      kind: 'browser-same-origin',
      fetchImpl: fetchMock as unknown as typeof fetch,
      onUnauthorized,
    });
    transport.setCredentials({ baseUrl: '/api/workbench/v1', bearerToken: VALID_TOKEN });

    const ok = await transport.fetchJson<{ ok: boolean }>('/capabilities');
    expect(ok.ok).toBe(true);
    expect(calls[0]?.url).toBe('/api/workbench/v1/capabilities');
    expect(calls[0]?.headers.get('authorization')).toBe(`Bearer ${VALID_TOKEN}`);

    await expect(transport.fetchJson('/sessions')).rejects.toBeInstanceOf(WorkbenchApiError);
    expect(transport.getCredentials()).toBeNull();
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
  });
});
