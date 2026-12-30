import { expect, it } from 'vitest';
import { audioFixture, subtitlesFixture } from '../test/video';
import i18n from './i18n';
import { audioLabels, subtitleLabels } from './track-labels';

const t = i18n.getFixedT('en');

it('names audio by language, kind and speakers', () => {
  const labels = audioLabels(
    [
      audioFixture(1, 'en', { channels: 6 }),
      audioFixture(2, 'en', { commentary: true, name: 'With the director' }),
      audioFixture(3, 'pt-BR', { audioDescription: true }),
      audioFixture(4, null, { channels: null }),
      audioFixture(5, null, { name: 'Isolated score', channels: 1 }),
    ],
    t,
    'en',
  );
  expect(labels).toEqual([
    'English, 5.1',
    'English, commentary, stereo',
    'Brazilian Portuguese, audio description, stereo',
    'Unknown language',
    'Isolated score, mono',
  ]);
});

it('tells subtitles apart that would have the same name', () => {
  const labels = subtitleLabels(
    [
      subtitlesFixture('1', 'en'),
      subtitlesFixture('2', 'en', { name: 'Signs' }),
      subtitlesFixture('3', 'en', { name: 'English' }),
      subtitlesFixture('4', 'en', { hearingImpaired: true }),
      subtitlesFixture('5', 'en', { forced: true }),
      subtitlesFixture('6', null),
      subtitlesFixture('7', null),
    ],
    t,
    'en',
  );
  expect(labels).toEqual([
    'English',
    'English (Signs)',
    'English 2',
    'English, for hard of hearing',
    'English, foreign speech only',
    'Unknown language',
    'Unknown language 2',
  ]);
});

it('names languages in that of the user', () => {
  expect(subtitleLabels([subtitlesFixture('1', 'en')], t, 'fr')).toEqual(['Anglais']);
});
