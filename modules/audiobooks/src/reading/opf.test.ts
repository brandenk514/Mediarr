import { describe, expect, it } from 'vitest';
import { parseAudiobookOpf } from './opf.js';
import { emptyAudiobookMetadata } from './metadata.js';

/**
 * The OPF sidecar of #405: the EPUB package document calibre and the
 * other tools write beside the audio. The parse is a textual scan — no
 * DTD machinery exists, so no external entity can ever be resolved.
 */
describe('parseAudiobookOpf', () => {
  const OPF = (body: string) =>
    [
      '<?xml version="1.0"?>',
      '<package xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf" version="3.0">',
      '<metadata>',
      body,
      '</metadata>',
      '</package>',
    ].join('\n');

  it('reads the dc elements of a typical OPF', () => {
    const metadata = parseAudiobookOpf(
      OPF([
        '<dc:title>The Hobbit</dc:title>',
        '<dc:subtitle>There and Back Again</dc:subtitle>',
        '<dc:creator opf:role="aut">J.R.R. Tolkien</dc:creator>',
        '<dc:creator opf:role="nrt">Andy Serkis</dc:creator>',
        '<dc:identifier opf:scheme="ISBN">9780261103283</dc:identifier>',
        '<dc:identifier opf:scheme="ASIN">B001234XYZ</dc:identifier>',
        '<dc:subject>Fantasy</dc:subject>',
        '<dc:subject>Adventure</dc:subject>',
        '<dc:tag>classic</dc:tag>',
        '<dc:language>eng</dc:language>',
        '<dc:date>1937-09-21</dc:date>',
        '<dc:publisher>Allen &amp; Unwin</dc:publisher>',
        '<dc:description>A tale of adventure.</dc:description>',
      ].join('\n')),
    );
    expect(metadata).toMatchObject({
      title: 'The Hobbit',
      subtitle: 'There and Back Again',
      authors: ['J.R.R. Tolkien'],
      narrators: ['Andy Serkis'],
      isbn: '9780261103283',
      asin: 'B001234XYZ',
      genres: ['Fantasy', 'Adventure'],
      tags: ['classic'],
      language: 'eng',
      publishDate: '1937-09-21',
      publishPrecision: 'day',
      publisher: 'Allen & Unwin',
      description: 'A tale of adventure.',
    });
  });

  it('reads the creators behind EPUB 3 meta refines, which outrank the attribute', () => {
    const metadata = parseAudiobookOpf(
      OPF([
        '<dc:creator id="c1" opf:role="aut">First Author</dc:creator>',
        '<dc:creator id="c2">Second Author</dc:creator>',
        '<meta refines="#c2" property="role">aut</meta>',
        '<dc:creator id="c3" opf:role="aut">Third Author</dc:creator>',
        '<meta refines="#c3" property="role">nrt</meta>',
      ].join('\n')),
    );
    expect(metadata.authors).toEqual(['First Author', 'Second Author']);
    expect(metadata.narrators).toEqual(['Third Author']);
  });

  it('keeps the first occurrence of a repeated element', () => {
    const metadata = parseAudiobookOpf(
      OPF('<dc:title>First</dc:title>\n<dc:title>Second</dc:title>'),
    );
    expect(metadata.title).toBe('First');
  });

  it('dedupes the repeated genres and tags', () => {
    const metadata = parseAudiobookOpf(
      OPF('<dc:subject>Fantasy</dc:subject>\n<dc:subject>fantasy</dc:subject>\n<dc:subject> Fantasy </dc:subject>'),
    );
    // The trim and the case decide: a repeat drops, and so does one that
    // differs only in whitespace around it.
    expect(metadata.genres).toEqual(['Fantasy', 'fantasy']);
  });

  it('reads calibre\'s series and its index, and the loose index behind a lone series', () => {
    const paired = parseAudiobookOpf(
      OPF(
        [
          '<meta name="calibre:series" content="The Long Earth"/>',
          '<meta name="calibre:series_index" content="3"/>',
        ].join('\n'),
      ),
    );
    expect(paired.series).toEqual({ name: 'The Long Earth', sequence: '3' });

    const loose = parseAudiobookOpf(
      OPF(
        [
          '<meta name="calibre:series" content="Discworld"/>',
          '<meta name="kobo:version" content="1"/>',
          '<meta name="calibre:series_index" content="7"/>',
        ].join('\n'),
      ),
    );
    expect(loose.series).toEqual({ name: 'Discworld', sequence: '7' });

    // A series without any index anywhere keeps its null.
    const bare = parseAudiobookOpf(OPF('<meta name="calibre:series" content="Discworld"/>'));
    expect(bare.series).toEqual({ name: 'Discworld', sequence: null });
  });

  it('reads the narrators from calibre\'s own metadata when no creator carries the role', () => {
    const metadata = parseAudiobookOpf(
      OPF(
        '<dc:creator opf:role="aut">Someone</dc:creator>\n' +
          '<meta name="calibre:user_metadata:#narrators" content="{&quot;#value#&quot;:[&quot;Andy Serkis&quot;,&quot;Andy Serkis&quot;,&quot; Fullcast &quot;]}"/>',
      ),
    );
    expect(metadata.narrators).toEqual(['Andy Serkis', 'Fullcast']);
  });

  it('strips the HTML a publisher stores in the description', () => {
    const metadata = parseAudiobookOpf(
      OPF('<dc:description><![CDATA[<p>A <b>tale</b> of &lt;adventure&gt;</p>]]></dc:description>'),
    );
    // The real tags come off; the encoded ones stay as visible text, the
    // way the sidecar readers decode them.
    expect(metadata.description).toBe('A tale of <adventure>');
  });

  it('decodes the entities and resolves none beyond them', () => {
    const metadata = parseAudiobookOpf(
      OPF(
        '<!DOCTYPE package [<!ENTITY xxe SYSTEM "file:///etc/passwd">]>\n' +
          '<dc:description>&lt;tag&gt; &amp;lt; &amp;amp; &#65;&#x42; &xxe;</dc:description>',
      ),
    );
    // The five entities and the numeric references decode; "&amp;lt;" is
    // the literal "&lt;" text, and the external entity stays as written —
    // the scan never reaches out for a DTD.
    expect(metadata.description).toBe('<tag> &lt; &amp; AB &xxe;');
  });

  it('answers an empty source for a file without the elements', () => {
    expect(parseAudiobookOpf('')).toEqual(emptyAudiobookMetadata());
    expect(parseAudiobookOpf('<html><body>not an OPF</body></html>')).toEqual(
      emptyAudiobookMetadata(),
    );
  });

  it('survives dirty markup without hanging or throwing', () => {
    // A tag that never closes, a self-closing title, an element opened
    // inside another: the one-pass scan reports the well-formed tags and
    // loses the rest, and never takes minutes on the damage.
    const metadata = parseAudiobookOpf(
      OPF([
        '<dc:title>Book',
        '<dc:creator opf:role="aut">Someone</dc:creator>',
        '<dc:description>Text</dc:description',
        '<dc:language>eng</dc:language>',
      ].join('\n')),
    );
    expect(metadata.authors).toEqual(['Someone']);
    expect(metadata.language).toBe('eng');
    expect(metadata.title).toBeNull();
  });

  it('reads a date at its own precision', () => {
    expect(parseAudiobookOpf(OPF('<dc:date>2021</dc:date>'))).toMatchObject({
      publishDate: '2021-01-01',
      publishPrecision: 'year',
    });
    expect(parseAudiobookOpf(OPF('<dc:date>not a date</dc:date>'))).toMatchObject({
      publishDate: null,
      publishPrecision: null,
    });
  });
});