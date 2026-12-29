import { expect, it } from 'vitest';
import { matchVersion } from './version-match.js';

const current = { schemaVersion: 40, mediarrVersion: '0.10.0' };

it.each([
  ['the same', 40, '0.10.0', 'same'],
  ['an older schema', 39, '0.10.0', 'older'],
  ['a newer schema, whatever its release', 41, '0.9.0', 'newer'],
  ['an older release, by number and not by letter', 40, '0.9.3', 'older'],
  ['a newer release that the restore command accepts', 40, 'v1.0.0', 'newer_compatible'],
  ['a build without a release', 40, 'dev', 'same'],
  ['no manifest', null, null, 'unknown'],
] as const)('recognises %s', (_name, schemaVersion, mediarrVersion, expected) => {
  expect(matchVersion({ schemaVersion, mediarrVersion }, current)).toBe(expected);
});
