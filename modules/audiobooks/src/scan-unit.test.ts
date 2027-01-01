import { describe, expect, it } from 'vitest';
import { audiobookScanUnit } from './scan-unit.js';

/**
 * The scan-unit rule (#406): what a change inside an audiobook folder
 * scans. The watcher (#647) asks it for the folder a change belongs to and
 * scans that once it is quiet — so the rule answers with the book #404's
 * grouping would make of the folder the change sits in.
 */
describe('audiobookScanUnit (#406)', () => {
  it('keeps a folder that names no disc as its own unit', () => {
    // The root folder's own scan answers the loose files it names.
    expect(audiobookScanUnit('')).toBe('');
    expect(audiobookScanUnit('Book')).toBe('Book');
    expect(audiobookScanUnit('Author/Book')).toBe('Author/Book');
    expect(audiobookScanUnit('Author/Series/Book')).toBe('Author/Series/Book');
  });

  it('maps a change below a disc folder to the book above it', () => {
    expect(audiobookScanUnit('Book/CD1')).toBe('Book');
    expect(audiobookScanUnit('Author/Book/CD1')).toBe('Author/Book');
    // The whole disc vocabulary, as #404's naming rules read it.
    expect(audiobookScanUnit('Author/Book/Disc 2')).toBe('Author/Book');
    expect(audiobookScanUnit('Author/Book/disk_03')).toBe('Author/Book');
    expect(audiobookScanUnit('Author/Book/cd-04')).toBe('Author/Book');
    // Below the disc: the nearest folder that names a disc decides.
    expect(audiobookScanUnit('Author/Book/CD1/Sub')).toBe('Author/Book');
  });

  it('maps a change below a disc to the folder above that disc', () => {
    // #404: a folder holding no audio whose every audio-holding folder
    // below it names a disc IS the book — its changes scan it, not its
    // discs.
    expect(audiobookScanUnit('Author/CD1')).toBe('Author');
    expect(audiobookScanUnit('Author/CD1/Sub')).toBe('Author');
    // A disc inside a disc: the nearest disc names the unit, and the scan
    // stays inside the folder above it.
    expect(audiobookScanUnit('Author/CD1/CD2')).toBe('Author/CD1');
  });

  it('treats a disc-named folder directly in the root folder as its own unit', () => {
    // The grouping makes such a folder the book itself when it holds audio,
    // and walks below it to the book when it does not — the changed folder
    // is the unit either way, and the root's own scan stays for loose files.
    expect(audiobookScanUnit('CD1')).toBe('CD1');
    expect(audiobookScanUnit('CD1/Sub')).toBe('CD1/Sub');
    expect(audiobookScanUnit('CD1/Sub/Deep')).toBe('CD1/Sub/Deep');
  });

  it('never answers below the folder or out of the tree', () => {
    for (const folder of [
      'Book',
      'Author/Book',
      'Author/Book/CD1',
      'Author/Book/CD1/Sub',
      'CD1',
      'CD1/Sub',
      'a/b/c/d/e',
    ]) {
      const unit = audiobookScanUnit(folder);
      expect(unit === '' || folder === unit || folder.startsWith(`${unit}/`)).toBe(true);
    }
  });
});