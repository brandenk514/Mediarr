import { describe, expect, it } from 'vitest';
import {
  exchangeJellyfinToken,
  probeJellyfin,
  probePlex,
  type HttpFetch,
} from './clients.js';

interface FakeResponseSpec {
  status: number;
  headers?: Record<string, string>;
  body?: unknown;
}

interface FakeCall {
  url: string;
  init?: { method?: string; headers?: Record<string, string>; body?: string };
}

function fakeFetch(responses: Array<FakeResponseSpec | Error>) {
  const calls: FakeCall[] = [];
  let index = 0;
  const fn: HttpFetch = async (url, init) => {
    calls.push({ url, init: init ? { method: init.method, headers: init.headers, body: init.body } : undefined });
    const spec = responses[index++];
    if (spec === undefined) throw new Error('fakeFetch: no response left');
    if (spec instanceof Error) throw spec;
    const headers = spec.headers ?? {};
    return {
      status: spec.status,
      headers: { get: (name: string) => headers[name.toLowerCase()] ?? null },
      json: async () => spec.body,
      text: async () =>
        typeof spec.body === 'string' ? spec.body : JSON.stringify(spec.body ?? ''),
    };
  };
  return { fn, calls };
}

describe('probePlex', () => {
  it('reports ok with the version from the X-Plex-Version header', async () => {
    const { fn, calls } = fakeFetch([{ status: 200, headers: { 'x-plex-version': '1.41.0.8967' } }]);
    const outcome = await probePlex('http://plex.local:32400', 'tok***', fn);
    expect(outcome).toEqual({ ok: true, version: '1.41.0.8967' });
    expect(calls[0]?.url).toBe('http://plex.local:32400/library/sections');
    expect(calls[0]?.init?.headers?.['X-Plex-Token']).toBe('tok***');
  });

  it('maps 401 to unauthorized', async () => {
    const { fn } = fakeFetch([{ status: 401 }]);
    expect(await probePlex('http://plex.local:32400', '***', fn)).toEqual({
      ok: false,
      message: 'unauthorized',
    });
  });

  it('maps network failures to unreachable', async () => {
    const { fn } = fakeFetch([new TypeError('fetch failed')]);
    expect(await probePlex('http://plex.local:32400', 'tok***', fn)).toEqual({
      ok: false,
      message: 'unreachable',
    });
  });

  it('maps timeouts to timeout', async () => {
    const timeoutError = new Error('The operation was aborted due to timeout');
    timeoutError.name = 'TimeoutError';
    const { fn } = fakeFetch([timeoutError]);
    expect(await probePlex('http://plex.local:32400', 'tok***', fn)).toEqual({
      ok: false,
      message: 'timeout',
    });
  });

  it('maps other statuses with the code in the message', async () => {
    const { fn } = fakeFetch([{ status: 502 }]);
    expect(await probePlex('http://plex.local:32400', 'tok***', fn)).toEqual({
      ok: false,
      message: 'unexpected_status_502',
    });
  });
});

describe('probeJellyfin', () => {
  it('validates the key via authenticated /System/Info and reports identity', async () => {
    const { fn, calls } = fakeFetch([
      { status: 200, body: { ServerName: 'Family JF', Version: '12.4.0' } },
    ]);
    const outcome = await probeJellyfin('http://jf.local:8096', 'api-***', fn);
    expect(outcome).toEqual({ ok: true, serverName: 'Family JF', version: '12.4.0' });
    expect(calls[0]?.url).toBe('http://jf.local:8096/System/Info');
    // Jellyfin 12.x ignores X-Emby-Token and authenticates via the token
    // inside the Authorization device header (verified against 12.4, #64).
    expect(calls[0]?.init?.headers?.['X-Emby-Token']).toBe('api-***');
    expect(calls[0]?.init?.headers?.['Authorization']).toContain('Token="api-***"');
  });

  it('stops at the key check when the key is rejected', async () => {
    const { fn, calls } = fakeFetch([{ status: 401 }]);
    expect(await probeJellyfin('http://jf.local:8096', '***', fn)).toEqual({
      ok: false,
      message: 'unauthorized',
    });
    expect(calls).toHaveLength(1);
  });

  it('never probes /Users/me, which rejects dashboard API keys on 12.x', async () => {
    // Regression for #81: a dashboard API key is not attached to a user, so
    // /Users/me answers 400 on 12.4 and the connection test failed for a
    // perfectly valid key. The probe must stick to /System/Info, which
    // accepts both API keys and user access tokens.
    const { fn, calls } = fakeFetch([{ status: 200, body: {} }]);
    const outcome = await probeJellyfin('http://jf.local:8096', 'api-***', fn);
    expect(outcome).toEqual({ ok: true, serverName: undefined, version: undefined });
    expect(calls.map((call) => call.url)).toEqual(['http://jf.local:8096/System/Info']);
  });

  it('maps network failures to unreachable', async () => {
    const { fn } = fakeFetch([new TypeError('fetch failed')]);
    expect(await probeJellyfin('http://jf.local:8096', 'api-***', fn)).toEqual({
      ok: false,
      message: 'unreachable',
    });
  });
});

describe('exchangeJellyfinToken', () => {
  it('returns the AccessToken from a successful authentication', async () => {
    const { fn, calls } = fakeFetch([
      { status: 200, body: { AccessToken: 'exchanged-token', User: { Name: 'bob' } } },
    ]);
    const outcome = await exchangeJellyfinToken(
      'http://jf.local:8096',
      'bob',
      'hunter2',
      fn,
    );
    expect(outcome).toEqual({ ok: true, token: 'exchanged-token', serverName: 'bob' });
    expect(calls[0]?.url).toBe('http://jf.local:8096/Users/AuthenticateByName');
    expect(calls[0]?.init?.method).toBe('POST');
    expect(calls[0]?.init?.headers?.['Content-Type']).toBe('application/json');
    // Jellyfin 12.x rejects the call without device identity in
    // Authorization, and the DTO field is Pw — verified against 12.4 (#64).
    expect(calls[0]?.init?.headers?.['Authorization']).toContain('MediaBrowser Client="Mediarr"');
    expect(JSON.parse(calls[0]?.init?.body ?? '{}')).toEqual({
      Username: 'bob',
      Pw: 'hunter2',
    });
  });

  it('maps rejected credentials to invalid_credentials', async () => {
    const { fn } = fakeFetch([{ status: 401 }]);
    expect(await exchangeJellyfinToken('http://jf.local:8096', 'bob', '***', fn)).toEqual({
      ok: false,
      message: 'invalid_credentials',
    });
  });

  it('maps a response without AccessToken to unexpected_response', async () => {
    const { fn } = fakeFetch([{ status: 200, body: {} }]);
    expect(await exchangeJellyfinToken('http://jf.local:8096', 'bob', 'pw', fn)).toEqual({
      ok: false,
      message: 'unexpected_response',
    });
  });
});