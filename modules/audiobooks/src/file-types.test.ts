import { describe, expect, it } from 'vitest';
import {
  AUDIO_EXTENSIONS,
  EBOOK_EXTENSIONS,
  IMAGE_EXTENSIONS,
  SIDECAR_EXTENSIONS,
  parseAudiobookFileRole,
} from './file-types.js';

/**
 * The role vocabulary follows audiobookshelf's scanner lists (#403):
 * every extension of those lists answers its role, whatever the path
 * around it, and nothing else does.
 */
describe('parseAudiobookFileRole', () => {
  it.each([...AUDIO_EXTENSIONS])('reads %s as audio', (extension) => {
    expect(parseAudiobookFileRole(`Book/file.${extension}`)).toBe('audio');
  });

  it.each([...EBOOK_EXTENSIONS])('reads %s as ebook', (extension) => {
    expect(parseAudiobookFileRole(`Book/file.${extension}`)).toBe('ebook');
  });

  it.each([...IMAGE_EXTENSIONS])('reads %s as cover', (extension) => {
    expect(parseAudiobookFileRole(`Book/cover.${extension}`)).toBe('cover');
  });

  it.each([...SIDECAR_EXTENSIONS])('reads %s as metadata', (extension) => {
    expect(parseAudiobookFileRole(`Book/metadata.${extension}`)).toBe('metadata');
  });

  it('compares extensions lower-cased, like audiobookshelf', () => {
    expect(parseAudiobookFileRole('Book/file.MP3')).toBe('audio');
    expect(parseAudiobookFileRole('Book/file.EPUB')).toBe('ebook');
    expect(parseAudiobookFileRole('Book/COVER.JPG')).toBe('cover');
  });

  it('reads the extension of the file name only', () => {
    // A folder named like an extension is not one.
    expect(parseAudiobookFileRole('Book.mp3/file')).toBeNull();
    expect(parseAudiobookFileRole('a/b/c/file.m4b')).toBe('audio');
    // Windows spellings count too, the same rule the layout uses.
    expect(parseAudiobookFileRole('Book\\file.m4b')).toBe('audio');
  });

  it('answers null for a file whose extension is none of the lists', () => {
    expect(parseAudiobookFileRole('Book/file.txt.bak')).toBeNull();
    expect(parseAudiobookFileRole('Book/file.mkv')).toBeNull();
    expect(parseAudiobookFileRole('Book/file')).toBeNull();
    // A name that is only a dot-file has no extension.
    expect(parseAudiobookFileRole('Book/.mp3')).toBeNull();
  });
});