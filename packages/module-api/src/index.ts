import type { Request, Response, Router } from 'express';
import type { MediarrDb } from '@mediarr/db';
import {
  ERROR_RESPONSE,
  LIST_QUERY,
  type IndexerSearchResponse,
  type ListQuery,
} from '@mediarr/shared';

export {
  createProviderLookups,
  type ProviderLookups,
  type ProviderLookupsOptions,
} from './provider-lookups.js';

/**
 * Minimal logging surface modules may use. The server adapts pino to this,
 * so modules never depend on a logging library directly.
 */
export interface MediarrLogger {
  info(msg: string): void;
  warn(msg: string): void;
  error(msg: string): void;
}

export interface ModuleDescriptor {
  /** Stable machine id, e.g. "tv", "movies", "music", "books". */
  id: string;
  /** Human-readable name shown in the UI. */
  name: string;
  description: string;
}

export interface IndexerSearchQuery {
  query: string;
  /** Media module id the search is for ('tv', …); mapped to indexer categories server-side. */
  mediaType: string;
  limit?: number;
  /** The library title the search is for; the answer then names its best release (#763). */
  titleId?: string;
}

/**
 * Cross-module indexer search capability (issue #78) — the in-process
 * equivalent of Prowlarr's app sync. Optional on ModuleContext: modules
 * whose server didn't wire it answer 503 from their search routes.
 */
export interface IndexerSearch {
  search(query: IndexerSearchQuery): Promise<IndexerSearchResponse>;
}

export interface ModuleContext {
  db: MediarrDb;
  logger: MediarrLogger;
  /** Enqueues a background job and returns the job id. */
  enqueueJob(jobName: string, data: unknown): Promise<string>;
  /** Indexer search fan-out (M4, issue #78); absent when the server wires no search. */
  indexerSearch?: IndexerSearch;
}

/**
 * The contract every media module (TV, Movies, Music, Books) implements.
 * Modules are registered with the server at startup and mounted under
 * /api/v1/modules/:moduleId.
 */
export interface MediarrModule {
  readonly descriptor: ModuleDescriptor;
  createRouter(ctx: ModuleContext): Router;
  onStartup?(ctx: ModuleContext): Promise<void>;
}

/**
 * Reads the search and paging parameters every module's lists share (issue
 * #395). Answers 400 and returns null when they are invalid.
 */
export function readListQuery(req: Request, res: Response): ListQuery | null {
  const parsed = LIST_QUERY.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json(ERROR_RESPONSE.parse({ error: 'invalid_query' }));
    return null;
  }
  return parsed.data;
}

/** One page of a list that is only complete once the rows are in memory. */
export function pageOf<T>(rows: readonly T[], { limit, offset = 0 }: ListQuery): T[] {
  return rows.slice(offset, limit === undefined ? undefined : offset + limit);
}

/** How many rows match, asking the database only when `rows` is one page of them. */
export async function totalOf(
  rows: readonly unknown[],
  { limit, offset }: ListQuery,
  count: () => Promise<number>,
): Promise<number> {
  return limit === undefined && offset === undefined ? rows.length : count();
}
