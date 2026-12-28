import { describe, expect, it } from 'vitest';
import { formatTrackDuration, musicFormatLabel, musicQualityBadgeText } from './music-helpers';

describe('musicQualityBadgeText', () => {
  it('renders the format label, uppercased', () => {
    expect(musicQualityBadgeText({ format: 'flac', bitrateKbps: null, gradedFrom: 'filename' })).toBe(
      'FLAC',
    );
    expect(musicQualityBadgeText({ format: 'opus', bitrateKbps: null, gradedFrom: 'filename' })).toBe(
      'OPUS',
    );
  });

  it('appends an explicitly-parsed bitrate only', () => {
    expect(
      musicQualityBadgeText({ format: 'mp3', bitrateKbps: 320, gradedFrom: 'filename' }),
    ).toBe('MP3 · 320kbps');
    expect(
      musicQualityBadgeText({ format: 'mp3', bitrateKbps: null, gradedFrom: 'filename' }),
    ).toBe('MP3');
  });

  it('renders no badge for ungraded rows', () => {
    expect(musicQualityBadgeText(null)).toBeNull();
  });
});

describe('musicFormatLabel', () => {
  it('uppercases the catalog format', () => {
    expect(musicFormatLabel('aac')).toBe('AAC');
  });
});

describe('formatTrackDuration', () => {
  it('renders m:ss with padded seconds', () => {
    expect(formatTrackDuration(124_000)).toBe('2:04');
    expect(formatTrackDuration(65_000)).toBe('1:05');
    expect(formatTrackDuration(0)).toBe('0:00');
  });

  it('rounds to the nearest second', () => {
    expect(formatTrackDuration(1_499)).toBe('0:01');
    expect(formatTrackDuration(60_400)).toBe('1:00');
  });

  it('renders an em dash for unknown durations', () => {
    expect(formatTrackDuration(null)).toBe('—');
  });
});
