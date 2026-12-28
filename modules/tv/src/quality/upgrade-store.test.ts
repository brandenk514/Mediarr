import { schema, type MediarrDb } from '@mediarr/db';
import type { TvQuality } from '@mediarr/shared';
import { drizzle } from 'drizzle-orm/pg-proxy';
import { describe, expect, it } from 'vitest';
import {
  createTvUpgradeStore,
  replaceableQualities,
  type TvUpgradeProfile,
} from './upgrade-store.js';

const WEB_1080: TvQuality = { resolution: '1080p', source: 'web' };

function profile(overrides: Partial<TvUpgradeProfile> = {}): TvUpgradeProfile {
  return { id: 'default', isDefault: true, qualities: [WEB_1080], upgradeAllowed: true, ...overrides };
}

describe('replaceableQualities', () => {
  it('holds everything below the cutoff, and nothing at or above it', () => {
    const qualities = replaceableQualities(profile());
    expect(qualities).toContainEqual({ resolution: '1080p', source: 'hdtv' });
    expect(qualities).toContainEqual({ resolution: '480p', source: 'dvd' });
    expect(qualities).not.toContainEqual(WEB_1080);
    expect(qualities).not.toContainEqual({ resolution: '1080p', source: 'bluray' });
  });

  it('is empty when upgrades are off or nothing is allowed', () => {
    expect(replaceableQualities(profile({ upgradeAllowed: false }))).toEqual([]);
    expect(replaceableQualities(profile({ qualities: [] }))).toEqual([]);
  });
});

/** Runs the store against recorded queries, with these profiles in the database. */
async function listWith(profiles: TvUpgradeProfile[]) {
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  const db = drizzle(
    async (sql, params) => {
      queries.push({ sql, params });
      if (!sql.includes('from "quality_profiles"')) return { rows: [] };
      return {
        rows: profiles.map(({ id, isDefault, qualities, upgradeAllowed }) => {
          const stored: Record<string, unknown> = {
            id,
            is_default: isDefault,
            qualities: JSON.stringify(qualities),
            upgrade_allowed: upgradeAllowed,
          };
          const columns = [...(/select (.*?) from/.exec(sql)?.[1] ?? '').matchAll(/"(\w+)"/g)];
          return columns.map(([, name]) => stored[name ?? ''] ?? null);
        }),
      };
    },
    { schema },
  ) as unknown as MediarrDb;
  await createTvUpgradeStore(db).listUpgradeCandidates();
  return queries.find(({ sql }) => sql.includes('from "tv_episodes"'))!;
}

describe('listUpgradeCandidates', () => {
  it('leaves out specials and episodes that are not monitored or have no file', async () => {
    const { sql } = await listWith([profile()]);
    // Both flags: switching a series off leaves its episodes' own flags on.
    expect(sql).toContain('"tv_series"."monitored" =');
    expect(sql).toContain('"tv_seasons"."season_number" <>');
    expect(sql).toContain('"tv_episodes"."monitored" =');
    // The has-file rule (#638) — the module's builder, with the gone mark
    // of the row's library file on the file_path branch (#639 review).
    expect(sql).toContain(
      '("tv_episodes"."media_item_id" is not null or ("tv_episodes"."file_path" is not null ' +
        'and not (exists (select 1 from library_files lf where lf.id = "tv_episodes"."library_file_id" ' +
        'and lf.gone_at is not null))))',
    );
  });

  it('applies the default profile to series without one, and each other to its own', async () => {
    const uhd = profile({
      id: 'uhd', isDefault: false, qualities: [{ resolution: '2160p', source: 'bluray' }],
    });
    const { sql, params } = await listWith([profile(), uhd]);
    expect(sql).toMatch(/"quality_profile_id" is null or "tv_series"\."quality_profile_id" not in/);
    expect(sql).toMatch(/"quality_profile_id" = \$/);
    // Only the 2160p profile would replace a 1080p web file.
    expect(params.filter((param) => param === '1080p/web')).toHaveLength(1);
  });

  it('finds nothing when no profile allows upgrades', async () => {
    const { sql } = await listWith([profile({ upgradeAllowed: false })]);
    expect(sql).toMatch(/and false\b/);
  });
});
