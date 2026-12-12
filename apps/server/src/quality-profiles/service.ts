import { z } from 'zod';
import type {
  QualityProfileRequest,
  TvQuality,
  TvQualityProfileDto,
} from '@mediarr/shared';
import { QUALITY } from '@mediarr/shared';
import type { QualityProfileRow, QualityProfileStore } from './store.js';

/** Static error codes only — never derived from user input or upstream bodies. */
export class QualityProfileError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
    this.name = 'QualityProfileError';
  }
}

export interface QualityProfileServiceDeps {
  store: QualityProfileStore;
  /**
   * Best-effort re-grade trigger (issue #110), fired after mutations that
   * change which qualities apply to the library: profile edits, profile
   * removals and series reassignments. Optional — profile management works
   * without it, and the manual trigger (POST /api/v1/tv/regrade) re-runs
   * the sweep any time.
   */
  triggerRegrade?: () => Promise<unknown>;
}

export interface QualityProfileService {
  list(): Promise<TvQualityProfileDto[]>;
  create(request: QualityProfileRequest): Promise<TvQualityProfileDto>;
  update(id: string, request: QualityProfileRequest): Promise<TvQualityProfileDto>;
  remove(id: string): Promise<void>;
  /** Assigns (or with null, resets to the default) a series' quality profile. */
  assignSeriesProfile(seriesId: string, profileId: string | null): Promise<{
    seriesId: string;
    profileId: string | null;
  }>;
}

/**
 * @mediarr/db stores `qualities` as raw jsonb (no dependency on shared), so
 * the shape is re-validated here on read. Stored rows are always written by
 * this service, so a failure here means data corruption, not user error.
 */
function toDto(row: QualityProfileRow): TvQualityProfileDto {
  const parsed = z.array(QUALITY).safeParse(row.qualities);
  if (!parsed.success) {
    throw new Error(`Quality profile ${row.id} has invalid stored qualities`);
  }
  return {
    id: row.id,
    name: row.name,
    isDefault: row.isDefault,
    qualities: parsed.data,
    upgradeAllowed: row.upgradeAllowed,
    createdAt: row.createdAt.toISOString(),
  };
}

function assertNoDuplicateQualities(qualities: TvQuality[]): void {
  const seen = new Set<string>();
  for (const quality of qualities) {
    const key = `${quality.resolution}/${quality.source}`;
    if (seen.has(key)) {
      throw new QualityProfileError(400, 'duplicate_quality');
    }
    seen.add(key);
  }
}

export function createQualityProfileService(
  deps: QualityProfileServiceDeps,
): QualityProfileService {
  async function assertNameFree(name: string, exceptId: string | null): Promise<void> {
    const existing = await deps.store.getByName(name);
    if (existing && existing.id !== exceptId) {
      throw new QualityProfileError(409, 'name_conflict');
    }
  }

  // Best-effort by design: the mutation that triggers the sweep is already
  // committed, and a failed enqueue must not fail the request — the manual
  // trigger (POST /api/v1/tv/regrade) is the recovery path.
  function queueRegrade(): void {
    void deps.triggerRegrade?.().catch(() => undefined);
  }

  return {
    async list() {
      const rows = await deps.store.list();
      return rows.map(toDto);
    },

    async create(request) {
      if (request.qualities.length === 0) {
        throw new QualityProfileError(400, 'empty_qualities');
      }
      assertNoDuplicateQualities(request.qualities);
      await assertNameFree(request.name, null);
      const row = await deps.store.insert({
        name: request.name,
        qualities: request.qualities,
        upgradeAllowed: request.upgradeAllowed,
      });
      return toDto(row);
    },

    async update(id, request) {
      const existing = await deps.store.getById(id);
      if (!existing) {
        throw new QualityProfileError(404, 'not_found');
      }
      if (request.qualities.length === 0) {
        throw new QualityProfileError(400, 'empty_qualities');
      }
      assertNoDuplicateQualities(request.qualities);
      // Keeping this profile's own name is not a conflict with itself.
      await assertNameFree(request.name, id);
      const row = await deps.store.update(id, {
        name: request.name,
        qualities: request.qualities,
        upgradeAllowed: request.upgradeAllowed,
      });
      if (!row) {
        throw new QualityProfileError(404, 'not_found');
      }
      queueRegrade();
      return toDto(row);
    },

    async remove(id) {
      const existing = await deps.store.getById(id);
      if (!existing) {
        throw new QualityProfileError(404, 'not_found');
      }
      // The seeded default is the fallback for every series whose assignment
      // is null or deleted; removing it would orphan the fallback.
      if (existing.isDefault) {
        throw new QualityProfileError(409, 'default_protected');
      }
      const removed = await deps.store.remove(id);
      if (!removed) {
        throw new QualityProfileError(404, 'not_found');
      }
      // Series that used this profile fall back to the default; their
      // effective profile changed, so sweep.
      queueRegrade();
    },

    async assignSeriesProfile(seriesId, profileId) {
      if (!(await deps.store.seriesExists(seriesId))) {
        throw new QualityProfileError(404, 'series_not_found');
      }
      if (profileId !== null) {
        const profile = await deps.store.getById(profileId);
        if (!profile) {
          throw new QualityProfileError(400, 'unknown_profile');
        }
      }
      const updated = await deps.store.setSeriesQualityProfileId(seriesId, profileId);
      if (!updated) {
        throw new QualityProfileError(404, 'series_not_found');
      }
      // The series' effective profile changed; sweep the library.
      queueRegrade();
      return { seriesId, profileId };
    },
  };
}