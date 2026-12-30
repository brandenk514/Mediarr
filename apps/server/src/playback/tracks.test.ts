import { describe, expect, it } from 'vitest';
import type { AudioTrack, FileDetails, SubtitleTrack } from '../library-details/details.js';
import { findSubtitleFiles } from '../media-files/subtitle-files.js';
import { chooseAudio, chooseSubtitles, listSubtitles, readTracks } from './tracks.js';

const audio = (index: number, language: string | null, more: Partial<AudioTrack> = {}) =>
  ({ index, language, name: null, default: false, commentary: false, audioDescription: false, ...more }) as AudioTrack;
const subtitles = (index: number, language: string | null, more: Partial<SubtitleTrack> = {}) => ({
  ...{ index, codec: 'subrip', language, name: null, default: false, commentary: false },
  ...{ forced: false, hearingImpaired: false },
  ...more,
});
const film = (more: Partial<FileDetails>) =>
  readTracks({ video: { index: 0 }, durationMs: 1000, audio: [], subtitles: [], ...more } as FileDetails);

describe('chooseAudio', () => {
  const details = film({
    audio: [
      audio(1, 'jpn', { default: true }),
      audio(2, 'eng', { name: 'Commentary by the director' }),
      audio(3, 'eng', { audioDescription: true }),
      audio(4, 'eng'),
      audio(5, 'pt-BR'),
      audio(6, 'por'),
    ],
  });
  const choose = (...args: [number?, string?, boolean?]) => {
    const [asked, language, audioDescription = false] = args;
    const wanted = language === undefined ? undefined : { language, audioDescription };
    return chooseAudio(details, asked, wanted)?.index;
  };

  it('takes what was asked for, else the language of before, else that of the file', () => {
    expect(choose()).toBe(1);
    expect(choose(2, 'en')).toBe(2);
    expect(choose(99, 'en')).toBe(4);
    expect(choose(undefined, 'en')).toBe(4);
    expect(choose(undefined, 'en', true)).toBe(3);
    expect(choose(undefined, 'pt')).toBe(6);
    expect(choose(undefined, 'pt-PT')).toBe(5);
    expect(choose(undefined, 'fr')).toBe(1);
  });

  it('keeps the track that needs no converting when it has the language', () => {
    const two = film({ audio: [audio(1, 'eng'), audio(2, 'eng', { default: true })] });
    expect(chooseAudio(two, undefined, { language: 'en', audioDescription: false })?.index).toBe(2);
  });
});

describe('chooseSubtitles', () => {
  const all = listSubtitles(
    film({
      subtitles: [
        subtitles(2, 'eng', { codec: 'hdmv_pgs_subtitle' }),
        subtitles(3, 'eng', { name: 'SDH' }),
        subtitles(4, 'eng'),
        subtitles(5, 'eng', { name: 'Forced' }),
        subtitles(6, 'ger', { forced: true }),
        subtitles(7, null, { codec: 'eia_608' }),
      ],
    }),
    findSubtitleFiles('Film.mkv', ['Film.fr.srt']),
    '/movies',
    true,
  );
  const choose = (...[asked, wanted, spoken = 'en']: [(string | null)?, object?, string?]) => {
    const own = wanted && { language: 'en', forced: false, hearingImpaired: false, ...wanted };
    const { chosen, forced } = chooseSubtitles(all, asked, own, audio(1, spoken));
    return [chosen?.dto.id, forced?.dto.id];
  };

  it('lists what can be shown', () => {
    expect(all.map(({ dto }) => dto.id)).toEqual(['2', '3', '4', '5', '6', expect.stringMatching(/^file-[0-9a-f]{16}$/)]);
    expect(all.at(-1)).toMatchObject({ source: { kind: 'file', path: '/movies/Film.fr.srt' } });
    expect(JSON.stringify(all.map(({ dto }) => dto))).not.toContain('Film');
  });

  it('shows none until someone chooses, except for foreign speech', () => {
    expect(choose()).toEqual([undefined, '5']);
    expect(choose(null, {})).toEqual([undefined, '5']);
    expect(choose(undefined, undefined, 'de')).toEqual([undefined, '6']);
    expect(choose(undefined, undefined, 'fr')).toEqual([undefined, undefined]);
  });

  it('takes what was asked for, else what fits the choice of before', () => {
    expect(choose('2', {})[0]).toBe('2');
    // Text, rather than what has to be drawn into the picture.
    expect(choose(undefined, {})[0]).toBe('4');
    expect(choose(undefined, { hearingImpaired: true })[0]).toBe('3');
    expect(choose(undefined, { forced: true })[0]).toBe('5');
    expect(choose(undefined, { language: 'es' })[0]).toBeUndefined();
  });
});
