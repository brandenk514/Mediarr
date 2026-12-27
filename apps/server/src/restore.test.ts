import { readdirSync } from 'node:fs';
import path from 'node:path';
import { MIGRATIONS_FOLDER } from '@mediarr/db';
import { describe, expect, it } from 'vitest';
import { journalMigrationCount, parseRestoreArgs } from './restore.js';

describe('parseRestoreArgs (#569)', () => {
  it('takes one backup name', () => {
    const args = parseRestoreArgs(['backup-20261226T163000Z.dump']);
    expect(args).toEqual({
      name: 'backup-20261226T163000Z.dump',
      yes: false,
      help: false,
      error: null,
    });
  });

  it('takes --yes in any position', () => {
    expect(parseRestoreArgs(['--yes', 'backup-x.dump']).yes).toBe(true);
    expect(parseRestoreArgs(['backup-x.dump', '--yes']).yes).toBe(true);
  });

  it('treats --help and -h as help', () => {
    expect(parseRestoreArgs(['--help']).help).toBe(true);
    expect(parseRestoreArgs(['-h']).help).toBe(true);
  });

  it('reports an unknown option', () => {
    const args = parseRestoreArgs(['backup-x.dump', '--force']);
    expect(args.error).toBe('unknown option: --force');
  });

  it('reports a second name', () => {
    const args = parseRestoreArgs(['backup-x.dump', 'backup-y.dump']);
    expect(args.error).toBe('only one backup name is accepted');
  });
});

describe('journalMigrationCount (#569)', () => {
  it('counts the migration journal this installation carries', () => {
    const count = journalMigrationCount();
    expect(Number.isInteger(count)).toBe(true);
    expect(count).toBeGreaterThan(0);
    // The journal and the migration files it names stay in step; a mismatch
    // would make the schema-version comparison meaningless.
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- reads this installation's own migration folder
    const files = readdirSync(MIGRATIONS_FOLDER).filter((entry) =>
      entry.endsWith('.sql'),
    ).length;
    expect(count).toBe(files);
  });

  it('resolves the journal inside the db package, not the server package', () => {
    expect(MIGRATIONS_FOLDER.endsWith(path.join('packages', 'db', 'drizzle'))).toBe(true);
  });
});