import { describe, expect, it } from 'vitest';
import { findAudiobookSidecars } from './sidecars.js';
import type { AudiobookFileRole } from '@mediarr/shared';

/**
 * The sidecars a book carries (#405): the exact names `desc.txt`,
 * `reader.txt` and `metadata.json`, and the first `.opf` and `.nfo` by
 * extension — only among the files the scan recorded as metadata, and
 * sorted by themselves so the same book scans the same way every run.
 */
function file(path: string, role: AudiobookFileRole = 'metadata', missingSince: Date | null = null) {
  return { path, role, missingSince };
}

describe('findAudiobookSidecars', () => {
  it('finds the exact names and the extensions', () => {
    const sidecars = findAudiobookSidecars([
      file('book/audio/01.mp3', 'audio'),
      file('book/cover.jpg', 'cover'),
      file('book/desc.txt'),
      file('book/reader.txt'),
      file('book/metadata.json'),
      file('book/book.opf'),
      file('book/book.nfo'),
    ]);
    expect(sidecars).toEqual({
      descTxt: 'book/desc.txt',
      readerTxt: 'book/reader.txt',
      metadataJson: 'book/metadata.json',
      opf: 'book/book.opf',
      nfo: 'book/book.nfo',
    });
  });

  it('matches the names whatever their case', () => {
    const sidecars = findAudiobookSidecars([file('book/DESC.TXT'), file('book/Metadata.JSON'), file('book/BOOK.NFO')]);
    expect(sidecars).toMatchObject({ descTxt: 'book/DESC.TXT', metadataJson: 'book/Metadata.JSON', nfo: 'book/BOOK.NFO' });
  });

  it('takes the first of a kind by path order, whatever order the files arrive in', () => {
    const sidecars = findAudiobookSidecars([
      file('book/z-extra.nfo'),
      file('book/a-book.nfo'),
      file('book/middle.nfo'),
    ]);
    expect(sidecars.nfo).toBe('book/a-book.nfo');
    const reversed = findAudiobookSidecars([
      file('book/middle.nfo'),
      file('book/z-extra.nfo'),
      file('book/a-book.nfo'),
    ]);
    expect(reversed.nfo).toBe('book/a-book.nfo');
  });

  it('consults only the files the scan recorded as metadata', () => {
    // An audio file, a cover or an ebook edition is never a sidecar.
    const sidecars = findAudiobookSidecars([
      file('book/desc.txt', 'audio'),
      file('book/metadata.json', 'cover'),
      file('book/book.opf', 'ebook'),
    ]);
    expect(sidecars).toEqual({
      descTxt: null,
      readerTxt: null,
      metadataJson: null,
      opf: null,
      nfo: null,
    });
  });

  it('skips the files the scan has not seen since a while (#405 review)', () => {
    // A sidecar marked missing is not there to read: the present one
    // behind it in path order answers instead, and a gone sidecar never
    // wins over the file that stands.
    const gone = new Date('2026-01-01T00:00:00Z');
    const sidecars = findAudiobookSidecars([
      file('book/a-gone.nfo', 'metadata', gone),
      file('book/b-here.nfo'),
      file('book/c-gone.txt', 'metadata', gone),
      file('book/desc.txt'),
    ]);
    expect(sidecars.nfo).toBe('book/b-here.nfo');
    expect(sidecars.descTxt).toBe('book/desc.txt');
    expect(findAudiobookSidecars([file('book/a-gone.nfo', 'metadata', gone)])).toEqual({
      descTxt: null,
      readerTxt: null,
      metadataJson: null,
      opf: null,
      nfo: null,
    });
  });

  it('answers nulls for a book that carries none', () => {
    expect(findAudiobookSidecars([])).toEqual({
      descTxt: null,
      readerTxt: null,
      metadataJson: null,
      opf: null,
      nfo: null,
    });
    expect(findAudiobookSidecars([file('book/notes.txt')])).toEqual({
      descTxt: null,
      readerTxt: null,
      metadataJson: null,      // notes.txt is not one of the exact names
      opf: null,
      nfo: null,
    });
  });
});