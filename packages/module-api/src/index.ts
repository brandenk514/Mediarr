import type { Router } from 'express';
import type { MediarrDb } from '@mediarr/db';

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
  /** Stable machine id, e.g. "tv", "movies", "music", "books", "games". */
  id: string;
  /** Human-readable name shown in the UI. */
  name: string;
  version: string;
  description: string;
}

export interface ModuleContext {
  db: MediarrDb;
  logger: MediarrLogger;
  /** Enqueues a background job and returns the job id. */
  enqueueJob(jobName: string, data: unknown): Promise<string>;
}

/**
 * The contract every media module (TV, Movies, Music, Books, Games) implements.
 * Modules are registered with the server at startup and mounted under
 * /api/v1/modules/:moduleId.
 */
export interface MediarrModule {
  readonly descriptor: ModuleDescriptor;
  createRouter(ctx: ModuleContext): Router;
  onStartup?(ctx: ModuleContext): Promise<void>;
}