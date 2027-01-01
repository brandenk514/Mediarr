import { describe, expect, it } from 'vitest';
import type { PlaybackFormat } from '@mediarr/shared';
import type { AudioTrack, FileDetails, SubtitleTrack, VideoTrack } from '../library-details/details.js';
import { comparePlans, nominalHeight, planPlayback, type Wishes } from './plan.js';

const VIDEO: VideoTrack = {
  ...{ index: 0, codec: 'h264', profile: 'High', level: 40, width: 1920, height: 1080 },
  ...{ pixelFormat: 'yuv420p', bitDepth: 8, frameRate: 24, interlaced: false },
  ...{ hdr: null, dolbyVision: null },
};
const HEVC_4K = { ...VIDEO, codec: 'hevc', width: 3840, height: 2160 };
const SOUND: AudioTrack = {
  ...{ index: 1, codec: 'aac', profile: 'LC', language: 'eng', name: null, default: false },
  ...{ commentary: false, channels: 2, channelLayout: 'stereo', sampleRate: 48000 },
  ...{ bitRate: null, audioDescription: false },
};
const DOLBY = { ...SOUND, codec: 'eac3', channels: 6 };

function details(more: Partial<FileDetails> = {}): FileDetails {
  return {
    ...{ container: 'matroska', durationMs: 1000, bitRate: 1000, video: VIDEO, audio: [SOUND] },
    ...{ subtitles: [], tags: null, chapters: null, overdriveMarkers: null },
    ...more,
  };
}

const H264 = { codec: 'h264', maxBitDepth: 8 };
const AV1 = { codec: 'av1', maxBitDepth: 10 };
/** Like Chrome: MKV is fine, Dolby sound is not. */
const CHROME: Wishes = {
  formats: (['mp4', 'matroska'] as const).map(
    (container): PlaybackFormat => ({ container, video: [H264, AV1], audio: ['aac', 'opus'] }),
  ),
  segments: { video: [H264, AV1], audio: ['aac', 'opus'] },
};
/** Like Safari: Dolby sound and HEVC are fine, MKV is not. */
const SAFARI: Wishes = {
  formats: [
    { container: 'mp4', video: [H264, { codec: 'hevc', maxBitDepth: 10 }], audio: ['aac', 'eac3'] },
  ],
  segments: { video: [H264, { codec: 'hevc', maxBitDepth: 10 }], audio: ['aac', 'eac3'] },
};
const plan = (more: Partial<FileDetails>, wishes: Wishes, maxHeight?: number) =>
  planPlayback(details(more), 'matroska', { ...wishes, maxHeight });
/** What is done to the picture and to the sound. */
const work = (...args: Parameters<typeof plan>) => {
  const { conversion } = plan(...args)!;
  if (conversion === null) return 'as it is';
  return [conversion.picture?.height ?? 'keep', conversion.sound?.convert ? 'convert' : 'keep'];
};

describe('planPlayback', () => {
  it('does as little as possible', () => {
    expect(work({}, CHROME)).toBe('as it is');
    // Only packed anew.
    expect(work({ audio: [DOLBY] }, SAFARI)).toEqual(['keep', 'keep']);
    // A playable picture is not converted for the sound.
    expect(work({ audio: [DOLBY] }, CHROME)).toEqual(['keep', 'convert']);
    expect(work({ video: { ...VIDEO, codec: 'av1', bitDepth: 10 }, audio: [DOLBY] }, CHROME)).toEqual(
      ['keep', 'convert'],
    );
    expect(work({ video: { ...VIDEO, codec: 'hevc' } }, CHROME)).toEqual([1080, 'keep']);
    expect(work({ video: { ...VIDEO, codec: 'hevc' }, audio: [DOLBY] }, CHROME)).toEqual([
      1080,
      'convert',
    ]);
  });

  it('converts what is in a container without proper times', () => {
    const avi = planPlayback(details({ container: 'avi' }), null, CHROME)!;
    expect(avi.conversion).toMatchObject({ picture: { height: 1080 }, sound: { convert: true } });
  });

  it('converts 4K to 1080p, unless the user asks for more', () => {
    expect(plan({ video: HEVC_4K }, CHROME)).toMatchObject({
      conversion: { picture: { height: 1080 } },
      quality: { options: [2160, 1080, 720, 480], current: 1080 },
    });
    expect(work({ video: HEVC_4K }, CHROME, 2160)).toEqual([2160, 'keep']);
    expect(work({ video: HEVC_4K }, SAFARI)).toEqual(['keep', 'keep']);
  });

  it('offers lower qualities, and converts for the one that was chosen', () => {
    expect(plan({}, CHROME)!.quality).toEqual({ options: [null, 720, 480], current: null });
    expect(plan({}, CHROME, 720)).toMatchObject({
      conversion: { picture: { height: 720 }, sound: { convert: false } },
      quality: { options: [null, 720, 480], current: 720 },
    });
    // It is no larger than that anyway.
    expect(plan({}, CHROME, 1080)).toMatchObject({ conversion: null, quality: { current: null } });
  });

  it('plays only files as they are for a client that knows no segments', () => {
    const old: Wishes = { formats: CHROME.formats };
    expect(plan({}, old)).toEqual({ conversion: null, quality: { options: [null], current: null } });
    expect(plan({ audio: [DOLBY] }, old)).toBeNull();
  });

  it('does not convert Dolby Vision without a fallback, whose colors would be wrong', () => {
    const dolbyVision = { profile: 5, fallback: null };
    expect(plan({ video: { ...HEVC_4K, dolbyVision } }, SAFARI)).toBeNull();
  });

  it('packs the file anew for another audio track, which a browser cannot choose', () => {
    const main = { ...SOUND, default: true };
    const german = { ...SOUND, index: 2, language: 'ger' };
    const file = details({ audio: [german, main] });
    expect(planPlayback(file, 'matroska', CHROME, { audio: main })?.conversion).toBeNull();
    expect(planPlayback(file, 'matroska', CHROME, { audio: german })?.conversion).toMatchObject({
      picture: { height: null },
      sound: { track: german, convert: false },
    });
    expect(planPlayback(file, 'matroska', { formats: CHROME.formats }, { audio: german })).toBeNull();
  });

  it('makes another picture to draw subtitles into it', () => {
    const subtitles = { index: 3, codec: 'hdmv_pgs_subtitle' } as SubtitleTrack;
    expect(planPlayback(details(), 'matroska', CHROME, { subtitles })).toMatchObject({
      conversion: { picture: { height: 1080, subtitles }, sound: { convert: false } },
      quality: { options: [1080, 720, 480], current: 1080 },
    });
  });

  it('converts music, and films without sound', () => {
    expect(plan({ video: null, audio: [{ ...SOUND, codec: 'wmav2' }] }, CHROME)).toMatchObject({
      conversion: { picture: null, sound: { convert: true } },
      quality: { options: [null], current: null },
    });
    expect(work({ audio: [] }, SAFARI)).toEqual(['keep', 'keep']);
  });
});

describe('nominalHeight', () => {
  it.each([
    [1920, 1080, 1080],
    [1920, 800, 1080],
    [3840, 1600, 2160],
    [4096, 1716, 2160],
    [1440, 1080, 1080],
    [1280, 536, 720],
    [720, 576, 576],
    [640, 480, 480],
  ])('calls %d×%d %dp', (width, height, nominal) => {
    expect(nominalHeight({ ...VIDEO, width, height })).toBe(nominal);
  });
});

describe('comparePlans', () => {
  const best = (files: FileDetails[], wishes: Wishes) =>
    files
      .map((file) => ({ details: file, plan: planPlayback(file, 'matroska', wishes)! }))
      .sort(comparePlans)[0]!.details;
  const small = details({ video: { ...VIDEO, width: 854, height: 480 } });
  const large = details();
  const largest = details({ video: HEVC_4K });

  it('takes the file that looks best in this browser, with the least work', () => {
    expect(best([small, large, largest], SAFARI)).toBe(largest);
    // 4K would be converted to 1080p, which the other one is already.
    expect(best([small, largest, large], CHROME)).toBe(large);
    expect(best([small, largest], CHROME)).toBe(largest);
    expect(best([largest, large, small], { ...CHROME, maxHeight: 480 })).toBe(small);
  });
});
