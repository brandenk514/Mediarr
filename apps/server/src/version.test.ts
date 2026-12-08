import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SERVER_VERSION } from './version.js';

describe('version', () => {
  it('stays in sync with package.json (drift check)', () => {
    const pkg = JSON.parse(
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- reads this package's own package.json for the drift check
      readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
    ) as { version: string };
    expect(SERVER_VERSION).toBe(pkg.version);
  });
});