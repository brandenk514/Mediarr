import { describe, expect, it } from 'vitest';
import { findSubtitleFiles } from './subtitle-files.js';

const names = (video: string, files: string[]) =>
  findSubtitleFiles(video, files).map(({ fileName }) => fileName);

describe('findSubtitleFiles', () => {
  it.each([
    ['Film.srt', { language: null, forced: false, hearingImpaired: false, name: null }],
    ['Film.en.srt', { language: 'en', format: 'srt' }],
    ['film.ENG.SRT', { language: 'en' }],
    ['Film.English.vtt', { language: 'en', format: 'vtt' }],
    ['Film.pt-BR.forced.srt', { language: 'pt-BR', forced: true }],
    ['Film.en.hi.srt', { language: 'en', hearingImpaired: true }],
    ['Film.hi.srt', { language: 'hi', hearingImpaired: false }],
    ['Film.hi.sdh.srt', { language: 'hi', hearingImpaired: true }],
    ['Film.en.cc.default.srt', { language: 'en', hearingImpaired: true, name: null }],
    ['Film.en-forced.srt', { language: 'en', forced: true, name: null }],
    ['Film.pt-BR_forced.srt', { language: 'pt-BR', forced: true, name: null }],
    ['Film.en_sdh.srt', { language: 'en', forced: false, hearingImpaired: true }],
    ['Film.en-hi.srt', { language: 'en', hearingImpaired: true }],
    ['Film.hi-IN.srt', { language: 'hi-IN', hearingImpaired: false }],
    ['Film.en.non-forced.srt', { language: 'en', forced: false, name: null }],
    ['Film.en.Commentary.ass', { language: 'en', name: 'Commentary', format: 'ass' }],
  ])('reads %s', (fileName, expected) => {
    expect(findSubtitleFiles('Film.mkv', ['Film.mkv', fileName])).toMatchObject([
      { fileName, ...expected },
    ]);
  });

  it('reads names that get longer in lower case', () => {
    const [found] = findSubtitleFiles('İki İyi.mkv', ['İki İyi.tr.forced.srt']);
    expect(found).toMatchObject({ language: 'tr', forced: true, name: null });
  });

  it('leaves the files of other videos in the folder alone', () => {
    const files = [
      ...['Show S01E01.mkv', 'Show S01E010.mkv', 'Show S01E01.en.srt', 'Show S01E010.en.srt'],
      ...['Film.mkv', 'Film.2.mkv', 'Film.en.srt', 'Film.2.srt', 'Film.2.en.srt'],
      ...['Filmed.srt', 'Film.nfo', 'Film.en.sub', 'Film'],
    ];
    expect(names('Show S01E01.mkv', files)).toEqual(['Show S01E01.en.srt']);
    expect(names('Film.mkv', files)).toEqual(['Film.en.srt']);
    expect(names('Film.2.mkv', files)).toEqual(['Film.2.en.srt', 'Film.2.srt']);
  });
});
