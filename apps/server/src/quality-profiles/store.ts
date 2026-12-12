import { eq } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import type { TvQuality } from '@mediarr/shared';

/**
 * Minimal persistence surface the quality-profile service (issue #109) needs,
 * so profile validation and series assignment can be tested without a live
 * Postgres (same pattern as RootFolderStore in root-folders/store.ts).
 * `qualities` is raw jsonb — the service validates the QUALITY shape because
 * @mediarr/db doesn't depend on @mediarr/shared.
 */
export interface QualityProfileRow {
  id: string;
  name: string;
  isDefault: boolean;
  qualities: unknown;
  upgradeAllowed: boolean;
  createdAt: Date;
}

export interface QualityProfileStore {
  list(): Promise<QualityProfileRow[]>;
  getById(id: string): Promise<QualityProfileRow | null>;
  getByName(name: string): Promise<QualityProfileRow | null>;
  /** The seeded default profile ('Any'), or null when none is flagged. */
  getDefault(): Promise<QualityProfileRow | null>;
  insert(row: {
    name: string;
    qualities: TvQuality[];
    upgradeAllowed: boolean;
    isDefault?: boolean;
  }): Promise<QualityProfileRow>;
  update(
    id: string,
    patch: { name?: string; qualities?: TvQuality[]; upgradeAllowed?: boolean },
  ): Promise<QualityProfileRow | null>;
  remove(id: string): Promise<boolean>;
  seriesExists(seriesId: string): Promise<boolean>;
  /** The assigned profile id; null means the series falls back to the default. */
  getSeriesQualityProfileId(seriesId: string): Promise<string | null>;
  setSeriesQualityProfileId(seriesId: string, profileId: string | null): Promise<boolean>;
}

export function createQualityProfileStore(db: MediarrDb): QualityProfileStore {
  return {
    async list() {
      return db.select().from(schema.tvQualityProfiles);
    },
    async getById(id) {
      const [row] = await db
        .select()
        .from(schema.tvQualityProfiles)
        .where(eq(schema.tvQualityProfiles.id, id))
        .limit(1);
      return row ?? null;
    },
    async getByName(name) {
      const [row] = await db
        .select()
        .from(schema.tvQualityProfiles)
        .where(eq(schema.tvQualityProfiles.name, name))
        .limit(1);
      return row ?? null;
    },
    async getDefault() {
      const [row] = await db
        .select()
        .from(schema.tvQualityProfiles)
        .where(eq(schema.tvQualityProfiles.isDefault, true))
        .limit(1);
      return row ?? null;
    },
    async insert(row) {
      const [created] = await db.insert(schema.tvQualityProfiles).values(row).returning();
      if (!created) {
        throw new Error('Quality profile insert returned no row');
      }
      return created;
    },
    async update(id, patch) {
      const [updated] = await db
        .update(schema.tvQualityProfiles)
        .set(patch)
        .where(eq(schema.tvQualityProfiles.id, id))
        .returning();
      return updated ?? null;
    },
    async remove(id) {
      const deleted = await db
        .delete(schema.tvQualityProfiles)
        .where(eq(schema.tvQualityProfiles.id, id))
        .returning();
      return deleted.length > 0;
    },
    async seriesExists(seriesId) {
      const [row] = await db
        .select({ id: schema.tvSeries.id })
        .from(schema.tvSeries)
        .where(eq(schema.tvSeries.id, seriesId))
        .limit(1);
      return row !== undefined;
    },
    async getSeriesQualityProfileId(seriesId) {
      const [row] = await db
        .select({ qualityProfileId: schema.tvSeries.qualityProfileId })
        .from(schema.tvSeries)
        .where(eq(schema.tvSeries.id, seriesId))
        .limit(1);
      if (!row) return null;
      return row.qualityProfileId;
    },
    async setSeriesQualityProfileId(seriesId, profileId) {
      const updated = await db
        .update(schema.tvSeries)
        .set({ qualityProfileId: profileId })
        .where(eq(schema.tvSeries.id, seriesId))
        .returning();
      return updated.length > 0;
    },
  };
}