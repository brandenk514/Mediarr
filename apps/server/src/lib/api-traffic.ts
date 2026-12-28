import type { Request, RequestHandler } from 'express';
import { API_PREFIX, type SystemApiLatencyDto, type SystemApiTrafficDto } from '@mediarr/shared';
import { isPlaybackTraffic } from '../playback/traffic.js';

/**
 * The API-traffic aggregates (M19, issue #266): a small metrics middleware
 * beside the pino-http request logging, which only writes per-request
 * access lines. Where the access log answers "what happened to this
 * request", this counts the traffic as a whole — request rate, latency
 * percentiles, error rate and the busiest endpoints — for the admin-only
 * system stats (#266). The aggregates live in process memory and reset
 * with the server; keeping their history in Redis is #515's sampling tier,
 * which reads these same aggregates.
 *
 * Everything is bounded: the latency ring holds the most recent samples,
 * the error rate and totals are plain counters, and the endpoint map keys
 * on route patterns — matched routes have a pattern, unmatched requests
 * collapse into one '*' bucket, so random paths cannot multiply the map.
 */

/** Latency samples kept for the percentiles and the rate window. */
const SAMPLE_RING_SIZE = 4096;

/** The window `requestsPerMinute` counts samples over. */
const RATE_WINDOW_MS = 60_000;

/** How many endpoints `topEndpoints` answers with. */
const TOP_ENDPOINTS_SHOWN = 10;

interface TrafficSample {
  /** When the request finished, on the injected clock. */
  at: number;
  /** The request's latency in milliseconds. */
  ms: number;
}

export interface ApiTrafficMetricsDeps {
  /** Injectable clock — the rate window is otherwise real time. */
  now?: () => number;
}

export interface ApiTrafficMetrics {
  /** Mounted beside the request logging; counts everything but health. */
  middleware: RequestHandler;
  /** The current aggregates — the apiTraffic section of the system stats. */
  snapshot(): SystemApiTrafficDto;
}

/**
 * Nearest-rank percentiles over latency samples: the value at position
 * ceil(q * n) of the sorted samples (index ceil(q * n) - 1). The smallest
 * sample is the floor, so an empty ring reads 0 ms rather than null —
 * `totalRequests` is what says "nothing seen yet".
 */
export function latencyPercentilesMs(samples: readonly number[]): SystemApiLatencyDto {
  if (samples.length === 0) {
    return { p50Ms: 0, p95Ms: 0, p99Ms: 0 };
  }
  const sorted = [...samples].sort((a, b) => a - b);
  const at = (quantile: number) =>
    sorted[Math.max(0, Math.ceil(quantile * sorted.length) - 1)] ?? 0;
  return { p50Ms: at(0.5), p95Ms: at(0.95), p99Ms: at(0.99) };
}

/**
 * The endpoint label: the method plus the full route pattern with its
 * mount prefix restored — "GET /api/v1/stats/system". Recovered from the
 * two request values the router never rewrites: `originalUrl` (the
 * untouched request path) and `route.path` (the matched route's pattern,
 * set on match and never restored — while `baseUrl` is, on a timing the
 * response events do not promise to beat). The prefix is the original
 * path minus the pattern's own segment count: every ':' segment of a
 * pattern matches exactly one path segment in this app's route vocabulary
 * (plain parameters and literals only — no optional or wildcard segments).
 * A request that matched no route gets the method and '*' — one bucket,
 * so unmatched paths cannot multiply the endpoint map.
 */
function endpointLabel(req: Request): string {
  // @types/express types `req.route` as `any`; the typeof check narrows it
  // to a string here — a route without a usable path buckets as unmatched
  // rather than throwing inside the counting middleware.
  const pattern: unknown = req.route?.path;
  if (typeof pattern !== 'string') {
    return `${req.method} *`;
  }
  const patternSegments = pattern.split('/').filter((segment) => segment !== '');
  const urlSegments = (req.originalUrl.split('?')[0] ?? '').split('/').filter((segment) => segment !== '');
  const prefixSegments = urlSegments.slice(
    0,
    Math.max(0, urlSegments.length - patternSegments.length),
  );
  const full = `/${[...prefixSegments, ...patternSegments].join('/')}`.replace(/\/{2,}/g, '/');
  return `${req.method} ${full}`;
}

export function createApiTrafficMetrics(deps: ApiTrafficMetricsDeps = {}): ApiTrafficMetrics {
  const now = deps.now ?? (() => Date.now());
  /** The most recent samples, oldest overwritten at capacity. */
  const ring: TrafficSample[] = [];
  let ringNext = 0;
  let totalRequests = 0;
  let totalErrors = 0;
  const endpoints = new Map<string, { requests: number; errors: number }>();

  function record(req: Request, ms: number, error: boolean): void {
    totalRequests += 1;
    if (error) {
      totalErrors += 1;
    }
    const sample: TrafficSample = { at: now(), ms };
    if (ring.length < SAMPLE_RING_SIZE) {
      ring.push(sample);
    } else {
      // eslint-disable-next-line security/detect-object-injection -- ringNext is kept inside the ring by the modulo below; the write is the ring's own overwrite
      ring[ringNext] = sample;
      ringNext = (ringNext + 1) % SAMPLE_RING_SIZE;
    }
    const label = endpointLabel(req);
    const entry = endpoints.get(label) ?? { requests: 0, errors: 0 };
    entry.requests += 1;
    if (error) {
      entry.errors += 1;
    }
    endpoints.set(label, entry);
  }

  return {
    middleware: (req, res, next) => {
      // The health endpoint is polled constantly and answers nothing
      // sensitive — out of the aggregates, the same as pino-http's access
      // log keeps it out (#99). A stream (#606) lasts as long as someone
      // watches, which says nothing about how fast the server answers.
      if (req.url === `${API_PREFIX}/health` || isPlaybackTraffic(req.url)) {
        next();
        return;
      }
      const start = process.hrtime.bigint();
      // Counting on 'close', not 'finish': it fires exactly once per
      // response — right after 'finish' on a normal completion, and on
      // its own when the client gives up first — so a request the client
      // abandons is counted too. Those are often the slowest requests;
      // leaving them out would flatter the percentiles. Their sample is
      // the time the client waited before leaving, which is the honest
      // latency for them.
      res.on('close', () => {
        // 5xx is the server's error; 4xx is client behavior and stays out
        // of the error rate (#266's "error rate" is server health).
        record(req, Number(process.hrtime.bigint() - start) / 1e6, res.statusCode >= 500);
      });
      next();
    },

    snapshot(): SystemApiTrafficDto {
      const cutoff = now() - RATE_WINDOW_MS;
      const recent = ring.filter((sample) => sample.at >= cutoff);
      return {
        requestsPerMinute: recent.length,
        totalRequests,
        errorRate: totalRequests === 0 ? null : totalErrors / totalRequests,
        latency: latencyPercentilesMs(ring.map((sample) => sample.ms)),
        topEndpoints: [...endpoints.entries()]
          .map(([endpoint, counts]) => ({ endpoint, ...counts }))
          .sort((a, b) => b.requests - a.requests || a.endpoint.localeCompare(b.endpoint))
          .slice(0, TOP_ENDPOINTS_SHOWN),
      };
    },
  };
}