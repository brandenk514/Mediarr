import { eq } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import { createNamingFormatStore, type NamingFormatStore } from '../naming/store.js';

/** The episode-naming format's key in the generic `settings` table (#111). */
export const EPISODE_NAMING_FORMAT_KEY = 'tv.episode-naming-format';

/** One tracked episode, joined for preview rendering (issue #111). */
export interface EpisodeNamingPreviewRow {
  episodeId: string;
  seriesTitle: string;
  seasonNumber: number;
  /** Text episode number per the tv_episodes contract: "5" or "5-6". */
  episodeNumber: string;
  title: string | null;
  /** The series' folder on disk; null until a root folder assigns one. */
  seriesPath: string | null;
}

export interface EpisodeNamingStore extends NamingFormatStore {
  getEpisodePreviewRow(episodeId: string): Promise<EpisodeNamingPreviewRow | null>;
}

export function createEpisodeNamingStore(db: MediarrDb): EpisodeNamingStore {
  return {
    ...createNamingFormatStore(db, EPISODE_NAMING_FORMAT_KEY, 'episode'),

    async getEpisodePreviewRow(episodeId) {
      const [row] = await db
        .select({
          episodeId: schema.tvEpisodes.id,
          seriesTitle: schema.tvSeries.title,
          seasonNumber: schema.tvSeasons.seasonNumber,
          episodeNumber: schema.tvEpisodes.episodeNumber,
          title: schema.tvEpisodes.title,
          seriesPath: schema.tvSeries.path,
        })
        .from(schema.tvEpisodes)
        .innerJoin(schema.tvSeasons, eq(schema.tvEpisodes.seasonId, schema.tvSeasons.id))
        .innerJoin(schema.tvSeries, eq(schema.tvSeasons.seriesId, schema.tvSeries.id))
        .where(eq(schema.tvEpisodes.id, episodeId))
        .limit(1);
      return row ?? null;
    },
  };
}
