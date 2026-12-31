import { Router } from 'express';
import { z } from 'zod';
import { ARTWORK_KIND, ARTWORK_TYPE, ARTWORK_WIDTHS } from '@mediarr/shared';
import type { ArtworkCache } from './cache.js';
import type { ArtworkStore } from './store.js';

const PARAMS = z.object({
  kind: ARTWORK_KIND,
  titleId: z.string().uuid(),
  type: ARTWORK_TYPE,
});
const QUERY = z.object({
  width: z.coerce.number().int().optional(),
  v: z.string().optional(),
});

/** Its address has the version, so the picture at it never changes. */
const CACHE_VERSION = 'private, max-age=2592000, immutable';
const CACHE_LATEST = 'private, max-age=300';
/** One run looks for everything that is lost, and holds up the questions to the providers. */
const LOST_PAUSE_MS = 60 * 60 * 1000;

/**
 * GET /artwork/:kind/:titleId/:type (issue #644), for signed-in users: the
 * pictures that Mediarr keeps. It only reads the cache and never waits for a
 * provider or a disk of the library. ARTWORK_MODULE says which module a kind
 * belongs to, for the access check of #558.
 */
export function artworkRoutes({
  store,
  cache,
  onLost,
  now = Date.now,
}: {
  store: Pick<ArtworkStore, 'version'>;
  cache: Pick<ArtworkCache, 'read'>;
  /** The cache was emptied: the pictures have to be made again. */
  onLost: () => Promise<void>;
  now?: () => number;
}): Router {
  const router = Router();
  let lostAt = Number.NEGATIVE_INFINITY;
  router.get('/:kind/:titleId/:type', async (req, res, next) => {
    const params = PARAMS.safeParse(req.params);
    const query = QUERY.safeParse(req.query);
    if (!params.success || !query.success) {
      res.status(400).json({ error: 'invalid_request' });
      return;
    }
    const { kind, titleId, type } = params.data;
    const widths: readonly number[] = ARTWORK_WIDTHS[type]; // eslint-disable-line security/detect-object-injection -- a checked key
    const width = query.data.width ?? widths[0]!;
    if (!widths.includes(width)) {
      res.status(400).json({ error: 'invalid_request' });
      return;
    }
    try {
      const version = await store.version(kind, titleId, type);
      const picture = version && (await cache.read({ kind, titleId, type, version }, width));
      if (!picture) {
        if (version && now() - lostAt >= LOST_PAUSE_MS) {
          lostAt = now();
          void onLost();
        }
        res.status(404).set('Cache-Control', 'no-store').json({ error: 'no_artwork' });
        return;
      }
      res
        .set('Content-Type', 'image/jpeg')
        .set('Cache-Control', query.data.v === version ? CACHE_VERSION : CACHE_LATEST)
        .send(picture);
    } catch (error) {
      next(error);
    }
  });
  return router;
}
