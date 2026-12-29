import { describe, expect, it } from 'vitest';
import { hasNfoFacts, MAX_NFO_BYTES, parseNfo, parseSeriesNfo } from './nfo.js';

/**
 * The sidecar NFO parse (M25, issue #640): a textual scan with no DTD
 * machinery — external entities cannot be resolved, and only the five XML
 * entities decode. Malformed markup never throws.
 */
describe('parseNfo', () => {
  it('reads the title, the year and the provider ids', () => {
    const facts = parseNfo(`<?xml version="1.0" encoding="UTF-8"?>
<movie>
  <title>The Matrix</title>
  <year>1999</year>
  <uniqueid type="tmdb">603</uniqueid>
  <uniqueid type="imdb">tt0133093</uniqueid>
</movie>`);
    expect(facts).toEqual({ tmdbId: 603, imdbId: 'tt0133093', title: 'The Matrix', year: 1999 });
  });

  it('reads ids inside CDATA and decodes the five XML entities', () => {
    const facts = parseNfo(
      '<movie><title><![CDATA[Amélie &amp; co]]></title><year>2001</year></movie>',
    );
    expect(facts.title).toBe('Amélie & co');
    expect(facts.year).toBe(2001);
  });

  it('decodes &amp; last: an escaped entity stays the text it escapes', () => {
    // "&amp;lt;" is the literal text "&lt;", not "<" — the order of the
    // decodes is what keeps an escaped tag from becoming markup.
    expect(parseNfo('<movie><title>A &amp;lt; B &amp;gt; C</title></movie>').title).toBe(
      'A &lt; B &gt; C',
    );
  });

  it('keeps every other entity as written — no external entity resolves', () => {
    expect(parseNfo('<movie><title>&unknownEntity;</title></movie>').title).toBe(
      '&unknownEntity;',
    );
  });

  it('takes the first uniqueid of each type and ignores the rest', () => {
    const facts = parseNfo(
      `<movie>
        <uniqueid type="tmdb">603</uniqueid>
        <uniqueid type="tmdb">999</uniqueid>
        <uniqueid type="imdb">tt0133093</uniqueid>
        <uniqueid type="imdb">tt0000000</uniqueid>
        <uniqueid type="freebase">/m/abc</uniqueid>
      </movie>`,
    );
    expect(facts).toEqual({ tmdbId: 603, imdbId: 'tt0133093', title: null, year: null });
  });

  it('rejects ids of the wrong shape and years outside the range', () => {
    expect(parseNfo('<movie><uniqueid type="tmdb">abc</uniqueid></movie>')).toEqual({
      tmdbId: null,
      imdbId: null,
      title: null,
      year: null,
    });
    expect(parseNfo('<movie><uniqueid type="imdb">133093</uniqueid></movie>').imdbId).toBeNull();
    expect(parseNfo('<movie><year>199</year></movie>').year).toBeNull();
    expect(parseNfo('<movie><year>nineteen ninety-nine</year></movie>').year).toBeNull();
    expect(parseNfo('<movie><year>1799</year></movie>').year).toBeNull();
  });

  it('reads the older, simpler id tags Jellyfin and Emby write (#687 review)', () => {
    // <tmdbid> and <imdbid> are the older form KODI-family libraries
    // write; they fill what the uniqueid scan left empty.
    const facts = parseNfo(
      '<movie><title>The Matrix</title><year>1999</year><tmdbid>603</tmdbid><imdbid>tt0133093</imdbid></movie>',
    );
    expect(facts).toEqual({ tmdbId: 603, imdbId: 'tt0133093', title: 'The Matrix', year: 1999 });
  });

  it('lets the uniqueid form outrank the legacy tags (#687 review)', () => {
    const facts = parseNfo(
      '<movie><uniqueid type="tmdb">43863</uniqueid><tmdbid>603</tmdbid><imdbid>tt0133093</imdbid></movie>',
    );
    expect(facts.tmdbId).toBe(43863);
    expect(facts.imdbId).toBe('tt0133093');
  });

  it('applies the same value rules to legacy tags (#687 review)', () => {
    // The client IMDb rule and the table id range govern the legacy tags
    // exactly as they govern the uniqueid form — one rule, every reader.
    expect(parseNfo('<movie><imdbid>133093</imdbid></movie>').imdbId).toBeNull();
    expect(parseNfo('<movie><imdbid>tt</imdbid></movie>').imdbId).toBeNull();
    expect(parseNfo('<movie><tmdbid>0</tmdbid></movie>').tmdbId).toBeNull();
    expect(parseNfo('<movie><tmdbid>99999999999</tmdbid></movie>').tmdbId).toBeNull();
    expect(parseNfo('<movie><tmdbid>abc</tmdbid></movie>').tmdbId).toBeNull();
  });

  it('answers all-null for malformed markup and empty files, never throwing', () => {
    const empty = { tmdbId: null, imdbId: null, title: null, year: null };
    expect(parseNfo('')).toEqual(empty);
    expect(parseNfo('<movie><title>Unclosed')).toEqual(empty);
    expect(parseNfo('not xml at all')).toEqual(empty);
    expect(hasNfoFacts(empty)).toBe(false);
  });

  it('hasNfoFacts reports whether anything was read', () => {
    expect(hasNfoFacts(parseNfo('<movie><year>1999</year></movie>'))).toBe(true);
    expect(hasNfoFacts(parseNfo('<movie></movie>'))).toBe(false);
  });

  it('caps the file size the reader will read at all (#640)', () => {
    // The contract nfo-reader.ts enforces before reading. Kodi lists the
    // whole cast and every picture, so 64 KB was too little (#687 review).
    expect(MAX_NFO_BYTES).toBe(1024 * 1024);
  });

  it('reads a file of the largest size in one pass, whatever is in it (#687 review)', () => {
    const unclosed = '<uniqueid type="tmdb">'.repeat(40_000);
    const started = performance.now();
    parseNfo(unclosed);
    expect(performance.now() - started).toBeLessThan(2_000);
    expect(parseNfo(`<title/><year>1999</year>${'<thumb>x</thumb>'.repeat(9_000)}<tmdbid>603</tmdbid>`))
      .toEqual({ tmdbId: 603, imdbId: null, title: null, year: 1999 });
  });
});

describe('parseSeriesNfo (#641)', () => {
  it('reads the id of TheTVDB and the year of the first episode', () => {
    expect(
      parseSeriesNfo(`<tvshow>
  <title>Doctor Who</title>
  <originaltitle>Other</originaltitle>
  <uniqueid type="tvdb" default="true">78804</uniqueid>
  <uniqueid type="tmdb">57243</uniqueid>
  <premiered>2005-03-26</premiered>
</tvshow>`),
    ).toEqual({ tmdbId: 57243, imdbId: null, tvdbId: '78804', title: 'Doctor Who', year: 2005 });
  });

  it('reads the older tags, and no id that is none', () => {
    expect(parseSeriesNfo('<tvshow><tvdbid>78804</tvdbid><year>2005</year></tvshow>')).toMatchObject(
      { tvdbId: '78804', year: 2005 },
    );
    expect(parseSeriesNfo('<tvshow><tvdbid>../x</tvdbid></tvshow>').tvdbId).toBeNull();
  });
});
