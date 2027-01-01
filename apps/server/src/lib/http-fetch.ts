/**
 * What the clients of download clients and indexers share. Every failure maps
 * to a static reason code — response bodies, URLs and credentials never flow
 * into messages, mirroring the config-error rule in apps/server/src/config.ts.
 * `fetchImpl` is injectable so they are testable without a live server.
 */

export interface FetchResponse {
  status: number;
  headers: {
    get(name: string): string | null;
    /** One entry per Set-Cookie header; `get` joins them with commas. */
    getSetCookie?(): string[];
  };
  json(): Promise<unknown>;
  /** Torznab speaks XML, and some answers are HTML. */
  text(): Promise<string>;
}

export type HttpFetch = (
  url: string,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    signal?: AbortSignal;
  },
) => Promise<FetchResponse>;

export const PROBE_TIMEOUT_MS = 10_000;

export interface ProbeOutcome {
  ok: boolean;
  serverName?: string;
  version?: string;
  /** Static reason code: unreachable, timeout, unauthorized, unexpected_status_<n>. */
  message?: string;
}

function fail(message: string): ProbeOutcome {
  return { ok: false, message };
}

/** Maps a thrown fetch error to the static codes that the clients share. */
export function classifyFetchError(error: unknown): ProbeOutcome {
  if (error instanceof Error && error.name === 'TimeoutError') {
    return fail('timeout');
  }
  return fail('unreachable');
}
