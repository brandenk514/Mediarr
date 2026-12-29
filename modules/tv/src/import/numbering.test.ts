import { describe, expect, it } from 'vitest';
import { readNumbering } from './numbering.js';
import { fileSeriesName, folderSeriesName, parseSeriesName, placeOf } from './series-name.js';

const show = parseSeriesName('Show');

describe('readNumbering (#641)', () => {
  it.each([
    ['Show - S01E01-E02.mkv', 1, [1, 2]],
    ['Show.S01E01.S01E02.mkv', 1, [1, 2]],
    ['Show.S01E01S01E02.mkv', 1, [1, 2]],
    ['1x01.mkv', 1, [1]],
    ['Show - 1x01-1x03.mkv', 1, [1, 2, 3]],
    ['Show - 1x01-02.mkv', 1, [1, 2]],
    ['Show S00E03.mkv', 0, [3]],
    // A number in the episode's title is not a second episode.
    ['Show.S01E07.100.Percent.1080p.mkv', 1, [7]],
    ['Show S01E01 02.mkv', 1, [1, 2]],
    ['Show 1x264.mkv', 1, [264]],
    ['Show - 1x05-24 Hours.mkv', 1, [5]],
    ['Show 1x05x06.mkv', 1, [5, 6]],
    ['Show - S01E05v2.mkv', 1, [5]],
    ['Show.S01E05-E06v2.1080p.mkv', 1, [5, 6]],
    ['Show 1x05v2.mkv', 1, [5]],
  ])('reads %s', (path, season, episodes) => {
    expect(readNumbering(path, show)).toEqual({ kind: 'numbered', season, episodes });
  });

  it.each([
    ['The Daily Show - 2024-03-15 - Guest.mkv', '2024-03-15'],
    ['The.Daily.Show.2024.03.15.1080p.WEB.DD5.1x264-GRP.mkv', '2024-03-15'],
  ])('reads the date of %s', (path, date) => {
    expect(readNumbering(path, null)).toEqual({ kind: 'date', date });
  });

  it.each([
    ['[Group] Show - 029v2 [1080p][ABCD].mkv', null, [29], true],
    ['05.mkv', null, [5], true],
    ['05 - Title.mkv', null, [5], true],
    ['05-06.mkv', null, [5, 6], true],
    ['05 Title.mkv', null, [5], false],
    ['100 Days Later.mkv', null, [100], false],
    ['Show 1071.mkv', null, [1071], true],
    ['Show - Episode 5.mkv', null, [5], true],
    ['Folge 05.mkv', null, [5], true],
    ['Episode 01-02.mkv', null, [1, 2], true],
    ['Ep01-02 - Title.mkv', null, [1, 2], true],
    ['E01-E02.mkv', null, [1, 2], true],
    ['Episode 5-24 Hours.mkv', null, [5], true],
    ['Episode 5 - 6 Days.mkv', null, [5], true],
    ['Show S2 - 05.mkv', 2, [5], true],
  ])('reads the bare number of %s', (path, season, episodes, certain) => {
    expect(readNumbering(path, show)).toEqual({ kind: 'bare', season, episodes, certain });
  });

  it('does not take a number in the title for the episode', () => {
    const series = parseSeriesName('24');
    expect(readNumbering('24 - 05.mkv', series)).toMatchObject({ episodes: [5] });
  });

  it.each([
    'Show - 12.5.mkv',
    'Show 1080p.mkv',
    'Show - 2012.mkv',
    'Show - 1x05 - 2x04.mkv',
    'VTS_01_1.VOB',
    '00001.m2ts',
    'Pilot.mkv',
  ])('reads no episode from %s', (path) => {
    expect(readNumbering(path, show)).toBeNull();
  });
});

describe('the names of a series (#641)', () => {
  it.each([
    ['Show (2010)/Season 01/a.mkv', 'Show (2010)', 1, true],
    ['Show/a.mkv', 'Show', null, false],
    ['Kids/Show/Specials/a.mkv', 'Kids/Show', 0, true],
    ['Show/Staffel 2/a.mkv', 'Show', 2, true],
    ['Show/Show.S03.1080p.WEB-GRP/a.mkv', 'Show', 3, true],
    ['Show.S03.1080p.WEB-GRP/a.mkv', 'Show.S03.1080p.WEB-GRP', 3, false],
    ['Show/S01-S05/a.mkv', 'Show', null, true],
    ['Show/Season 1/VIDEO_TS/a.vob', 'Show', 1, true],
    ['Season 1/a.mkv', null, 1, false],
    ['a.mkv', null, null, false],
  ])('finds the series folder of %s', (path, folder, season, inSeasonFolder) => {
    expect(placeOf(path)).toMatchObject({ folder, season, inSeasonFolder });
  });

  it.each([
    ['Doctor Who (2005) {tvdb-78804}', [['Doctor Who', 2005, null]]],
    ['The Office (US)', [['The Office', null, 'US']]],
    ['Ghosts (2021) (UK)', [['Ghosts', 2021, 'GB']]],
    ['Breaking.Bad.S01.1080p.BluRay-GRP', [['Breaking Bad', null, null]]],
    // Without parentheses the year may belong to the title.
    ['Space 1999', [['Space 1999', null, null], ['Space', 1999, null]]],
    ['1923', [['1923', null, null]]],
  ])('reads the folder %s', (name, claims) => {
    expect(
      folderSeriesName(name)?.claims.map(({ title, year, country }) => [title, year, country]),
    ).toEqual(claims);
  });

  it.each([
    ['The.Daily.Show.2024.03.15.Guest.DD5.1x264.mkv', 'The Daily Show'],
    ['[Group] Frieren S2 - 05 [1080p].mkv', 'Frieren'],
    ['Bluey - Episode 5.mkv', 'Bluey'],
    ['Bluey.S01E01.mkv', 'Bluey'],
    ['Bluey 1x05x06.mkv', 'Bluey'],
    ['Bluey - S01E05v2.mkv', 'Bluey'],
    ['E01-E02.mkv', undefined],
  ])('reads the series in %s', (path, title) => {
    expect(fileSeriesName(path)?.written).toBe(title);
  });

  it('stays fast on hostile names', () => {
    const started = performance.now();
    for (const filler of [' ', '-', '- ', 'e', '9', ' 1', '-1', '(', '[', '1x01-', ' s1', '(2010)']) {
      const name = `Show ${filler.repeat(120)}x`;
      placeOf(`${name}/${name}/a.mkv`);
      fileSeriesName(`${name}.mkv`);
      readNumbering(`${name}.mkv`, show);
    }
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});
