import { z } from 'zod';
import {
  and,
  asc,
  count,
  eq,
  inArray,
  isNull,
  ne,
  notInArray,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import { artworkVersion, containsText, onPage, schema, type MediarrDb } from '@mediarr/db';
import {
  QUALITY,
  allQualities,
  type ListQuery,
  type TvQuality,
  type TvUpgradeCandidateDto,
} from '@mediarr/shared';
import {
  parseEpisodeQuality,
  seriesArtworkUrls,
  type TvMissingEpisodeRow,
} from '../calendar/store.js';
import { libraryFileGone, tvEpisodeHasFile } from '../library/has-file.js';
import { isUpgrade, preferredQuality } from './grade.js';

/**
 * Episodes that have a file below the cutoff of their series' profile (issue
 * #593), by the rules of the movies' wanted list (#37): against the stored
 * filename grade, never guessed, and only where the profile allows upgrades.
 *
 * A library has far more episodes than movies, so the database picks them.
 * The grading rules still have one home: `isUpgrade` names the qualities that
 * each profile would replace, and the query looks for exactly those.
 */

export interface TvUpgradeCandidateRow extends Omit<TvMissingEpisodeRow, 'airDate'> {
  airDate: Date | null;
  preferredQuality: TvQuality;
}

export interface TvUpgradeStore {
  /**
   * One page by series, season and episode, and how to count all pages.
   * Episodes that aren't monitored and specials are left out, as they are of
   * the missing list. So is every episode of a series that isn't monitored:
   * its switch leaves the episodes' own flags alone, and nothing in the UI can
   * change those. A search looks at the series and episode titles.
   */
  listUpgradeCandidates(query?: ListQuery): Promise<{
    rows: TvUpgradeCandidateRow[];
    count: () => Promise<number>;
  }>;
}

export interface TvUpgradeProfile {
  id: string;
  isDefault: boolean;
  qualities: TvQuality[];
  upgradeAllowed: boolean;
}

/** The qualities a profile would replace; empty when it allows no upgrades. */
export function replaceableQualities(profile: TvUpgradeProfile): TvQuality[] {
  return allQualities().filter((quality) =>
    isUpgrade({ ...quality, gradedFrom: 'filename' }, profile.qualities, profile.upgradeAllowed),
  );
}

export function toUpgradeCandidateDto(row: TvUpgradeCandidateRow): TvUpgradeCandidateDto {
  return {
    episodeId: row.episodeId,
    seriesId: row.seriesId,
    seriesTitle: row.seriesTitle,
    seasonNumber: row.seasonNumber,
    episodeNumber: row.episodeNumber,
    title: row.title,
    airDate: row.airDate?.toISOString() ?? null,
    stillUrl: row.stillUrl,
    monitored: row.monitored,
    hasFile: true,
    quality: parseEpisodeQuality(row.quality),
    ...seriesArtworkUrls(row),
    preferredQuality: row.preferredQuality,
  };
}

export function createTvUpgradeStore(db: MediarrDb): TvUpgradeStore {
  async function listProfiles(): Promise<TvUpgradeProfile[]> {
    const rows = await db
      .select()
      .from(schema.qualityProfiles)
      .where(eq(schema.qualityProfiles.module, 'tv'));
    return rows.map((row) => {
      // Written by the profile service only, so this means corruption.
      const parsed = z.array(QUALITY).safeParse(row.qualities);
      if (!parsed.success) {
        throw new Error(`TV quality profile ${row.id} has invalid stored qualities`);
      }
      return {
        id: row.id,
        isDefault: row.isDefault,
        qualities: parsed.data,
        upgradeAllowed: row.upgradeAllowed,
      };
    });
  }

  /** The series that use a profile; the default one also covers those without. */
  function usesProfile(profile: TvUpgradeProfile, profiles: TvUpgradeProfile[]): SQL | undefined {
    const assigned = schema.tvSeries.qualityProfileId;
    if (!profile.isDefault) return eq(assigned, profile.id);
    const others = profiles.filter(({ id }) => id !== profile.id).map(({ id }) => id);
    return or(isNull(assigned), notInArray(assigned, others));
  }

  const { quality } = schema.tvEpisodes;
  const gradedAs = sql<string>`${quality}->>'resolution' || '/' || (${quality}->>'source')`;

  function isCandidate(profiles: TvUpgradeProfile[], q?: string): SQL | undefined {
    const replaceable = profiles.flatMap((profile) => {
      const names = replaceableQualities(profile).map(
        ({ resolution, source }) => `${resolution}/${source}`,
      );
      return names.length === 0
        ? []
        : [and(usesProfile(profile, profiles), inArray(gradedAs, names))];
    });
    return and(
      eq(schema.tvSeries.monitored, true),
      eq(schema.tvEpisodes.monitored, true),
      ne(schema.tvSeasons.seasonNumber, 0),
      tvEpisodeHasFile(),
      // Anything else in the slot counts as not graded (parseEpisodeQuality).
      sql`${quality}->>'gradedFrom' = 'filename'`,
      or(...replaceable) ?? sql`false`,
      containsText(q, schema.tvSeries.title, schema.tvEpisodes.title),
    );
  }

  return {
    async listUpgradeCandidates(query = {}) {
      const profiles = await listProfiles();
      const where = isCandidate(profiles, query.q);
      const rows = await onPage(
        db
          .select({
            episodeId: schema.tvEpisodes.id,
            seriesId: schema.tvSeries.id,
            seriesTitle: schema.tvSeries.title,
            seriesPosterUrl: schema.tvSeries.posterUrl,
            seriesBackdropPath: schema.tvSeries.backdropPath,
            seriesCoverVersion: artworkVersion('series', 'cover'),
            seriesBackdropVersion: artworkVersion('series', 'backdrop'),
            qualityProfileId: schema.tvSeries.qualityProfileId,
            seasonNumber: schema.tvSeasons.seasonNumber,
            episodeNumber: schema.tvEpisodes.episodeNumber,
            title: schema.tvEpisodes.title,
            airDate: schema.tvEpisodes.airDate,
            stillUrl: schema.tvEpisodes.stillUrl,
            monitored: schema.tvEpisodes.monitored,
            mediaItemId: schema.tvEpisodes.mediaItemId,
            filePath: schema.tvEpisodes.filePath,
            // The gone mark of the episode's library file (#639 review):
            // the row keeps the missing-episode shape whole.
            libraryFileGone: libraryFileGone(schema.tvEpisodes.libraryFileId),
            quality,
          })
          .from(schema.tvEpisodes)
          .innerJoin(schema.tvSeasons, eq(schema.tvEpisodes.seasonId, schema.tvSeasons.id))
          .innerJoin(schema.tvSeries, eq(schema.tvSeasons.seriesId, schema.tvSeries.id))
          .where(where)
          .orderBy(
            asc(schema.tvSeries.title),
            asc(schema.tvSeries.id),
            asc(schema.tvSeasons.seasonNumber),
            // Text, because one row can hold "5-6": by its first number.
            sql`substring(${schema.tvEpisodes.episodeNumber} from '^[0-9]{1,9}')::int`,
            asc(schema.tvEpisodes.id),
          )
          .$dynamic(),
        query,
      );
      const fallback = profiles.find(({ isDefault }) => isDefault);
      return {
        rows: rows.flatMap(({ qualityProfileId, ...row }) => {
          const profile = profiles.find(({ id }) => id === qualityProfileId) ?? fallback;
          const preferred = profile ? preferredQuality(profile.qualities) : null;
          // The query only finds rows whose profile prefers something.
          return preferred === null ? [] : [{ ...row, preferredQuality: preferred }];
        }),
        count: async () => {
          const [row] = await db
            .select({ total: count() })
            .from(schema.tvEpisodes)
            .innerJoin(schema.tvSeasons, eq(schema.tvEpisodes.seasonId, schema.tvSeasons.id))
            .innerJoin(schema.tvSeries, eq(schema.tvSeasons.seriesId, schema.tvSeries.id))
            .where(where);
          return row?.total ?? 0;
        },
      };
    },
  };
}
