import { describe, expect, it } from 'vitest';
import { MAX_PDF_SCAN_WINDOW_BYTES, parsePdfDetails } from './pdf.js';

/**
 * The PDF details scan (M25, issue #643): the /Info dictionary and the XMP
 * packet, read from the two bounded windows, with the usability gate the
 * issue names — a placeholder ("Microsoft Word - final2") names nothing,
 * and a wrong name is worse than the path's name.
 */

const PDF = '%PDF-1.4\n';

function window(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function info(title: string | null, author: string | null): string {
  const parts: string[] = [];
  if (title !== null) {
    parts.push(`/Title (${title})`);
  }
  if (author !== null) {
    parts.push(`/Author (${author})`);
  }
  return `<< ${parts.join(' ')} >>`;
}

describe('parsePdfDetails', () => {
  it('answers null when the head is not a PDF at all', () => {
    expect(parsePdfDetails(window('PK\u0003\u0004junk'), window('PK\u0003\u0004junk'))).toBeNull();
    expect(parsePdfDetails(new Uint8Array(0), new Uint8Array(0))).toBeNull();
    expect(parsePdfDetails(window('%PDF'), window('%PDF'))).toBeNull();
  });

  it('reads the /Info dictionary from the head window', () => {
    const head = `${PDF}1 0 obj\n${info('Dune', 'Frank Herbert')}\nendobj\n`;
    expect(parsePdfDetails(window(head), window(head))).toEqual({
      title: 'Dune',
      author: 'Frank Herbert',
    });
  });

  it('reads the /Info from the tail window when the head carries none', () => {
    const head = `${PDF}stream data\n`;
    const tail = `trailer\n${info('Dune', 'Frank Herbert')}\nstartxref\n%%EOF\n`;
    expect(parsePdfDetails(window(head), window(tail))).toEqual({
      title: 'Dune',
      author: 'Frank Herbert',
    });
  });

  it('prefers the head window over the tail', () => {
    const head = `${PDF}${info('Head Title', null)}`;
    const tail = `${PDF}${info('Tail Title', null)}`;
    expect(parsePdfDetails(window(head), window(tail))?.title).toBe('Head Title');
  });

  it('reads the XMP packet when /Info says nothing', () => {
    const head = `${PDF}stream data\n`;
    const tail = `xref\ntrailer\n<< /Size 42 >>\n<dc:title>Dune</dc:title>\n<dc:creator>Frank Herbert</dc:creator>\n`;
    expect(parsePdfDetails(window(head), window(tail))).toEqual({
      title: 'Dune',
      author: 'Frank Herbert',
    });
  });

  it('takes the first author from an rdf:Seq', () => {
    const tail =
      '<dc:creator><rdf:Seq><rdf:li>Frank Herbert</rdf:li><rdf:li>Brian Herbert</rdf:li></rdf:Seq></dc:creator>';
    expect(parsePdfDetails(window(PDF), window(tail))?.author).toBe('Frank Herbert');
  });

  it('rejects the placeholder names the issue names', () => {
    // "Microsoft Word - final2" — the authoring tool invented a name.
    expect(
      parsePdfDetails(window(`${PDF}${info('Microsoft Word - final2', null)}`), window(PDF)),
    ).toEqual({ title: null, author: null });
    expect(parsePdfDetails(window(`${PDF}${info('Untitled', null)}`), window(PDF))).toEqual({
      title: null,
      author: null,
    });
    // The placeholder falls past to the next candidate — the tail's real one.
    const head = `${PDF}${info('Microsoft Word - final2', null)}`;
    const tail = `${PDF}${info('Dune', null)}`;
    expect(parsePdfDetails(window(head), window(tail))?.title).toBe('Dune');
  });

  it('rejects a name holding control characters', () => {
    // The octal escapes decode to \x01 and \x7f — the usability gate's range.
    expect(
      parsePdfDetails(window(`${PDF}${info('Dune\\001', 'Frank Herbert')}`), window(PDF)),
    ).toEqual({ title: null, author: 'Frank Herbert' });
    expect(parsePdfDetails(window(`${PDF}${info('Dune\\177', null)}`), window(PDF))?.title).toBeNull();
  });

  it('decodes hex strings, UTF-16BE included', () => {
    // FEFF is the UTF-16BE BOM; D-u-n-e follows.
    const utf16 = `${PDF}<< /Title <FEFF00440075006E0065> >>`;
    expect(parsePdfDetails(window(utf16), window(utf16))?.title).toBe('Dune');
    const plain = `${PDF}<< /Title <44756E65> >>`;
    expect(parsePdfDetails(window(plain), window(plain))?.title).toBe('Dune');
  });

  it('decodes the escapes and nested parens a literal can hold', () => {
    const head = `${PDF}<< /Title ((Nested) \\(Escaped\\) \\\\) /Author (Dun\\145) >>`;
    expect(parsePdfDetails(window(head), window(head))).toEqual({
      title: '(Nested) (Escaped) \\',
      author: 'Dune',
    });
  });

  it('vanishes a line continuation', () => {
    const head = `${PDF}<< /Title (Dune\\\nMessiah) >>`;
    expect(parsePdfDetails(window(head), window(head))?.title).toBe('DuneMessiah');
  });

  it('skips an unterminated literal and goes on', () => {
    const head = `${PDF}<< /Title (Dune`;
    const tail = '<dc:title>Dune</dc:title>';
    expect(parsePdfDetails(window(head), window(tail))).toEqual({
      title: 'Dune',
      author: null,
    });
  });

  it('does not mistake /Titles for /Title', () => {
    const head = `${PDF}<< /Titles (Wrong) /Title (Right) >>`;
    expect(parsePdfDetails(window(head), window(head))?.title).toBe('Right');
  });

  it('collapses the whitespace a pretty-printed packet carries', () => {
    const tail = '<dc:title>\n    Dune\n    Messiah\n  </dc:title>';
    expect(parsePdfDetails(window(PDF), window(tail))?.title).toBe('Dune Messiah');
  });

  it('decodes the XMP entities', () => {
    const tail = '<dc:title>A&#x2014;B &amp; C &lt;D&gt;&#65;</dc:title>';
    expect(parsePdfDetails(window(PDF), window(tail))?.title).toBe('A—B & C <D>A');
    // &amp; decodes last: "&amp;lt;" is the literal text "&lt;", not "<".
    const double = '<dc:title>&amp;lt;</dc:title>';
    expect(parsePdfDetails(window(PDF), window(double))?.title).toBe('&lt;');
  });

  it('rejects a name longer than a name', () => {
    const at = `${PDF}<< /Title (${ 'a'.repeat(300) }) >>`;
    expect(parsePdfDetails(window(at), window(at))?.title).toHaveLength(300);
    const over = `${PDF}<< /Title (${'a'.repeat(301)}) >>`;
    expect(parsePdfDetails(window(over), window(over))?.title).toBeNull();
  });

  it('answers both null for a PDF that says nothing', () => {
    const head = `${PDF}1 0 obj\n<< /Type /Catalog >>\nendobj\n`;
    expect(parsePdfDetails(window(head), window(head))).toEqual({
      title: null,
      author: null,
    });
  });

  it('reads title and author from different sources', () => {
    const head = `${PDF}${info('Dune', null)}`;
    const tail = '<dc:creator>Frank Herbert</dc:creator>';
    expect(parsePdfDetails(window(head), window(tail))).toEqual({
      title: 'Dune',
      author: 'Frank Herbert',
    });
  });

  it('reads a title with non-ASCII through the latin1 window', () => {
    const head = `${PDF}${info('Düne', null)}`;
    expect(parsePdfDetails(window(head), window(head))?.title).toBe('Düne');
  });

  it('never throws on a window full of noise', () => {
    const head = `${PDF}(/Title <\\((((`;
    const tail = '><<<(((\\\u0000';
    expect(parsePdfDetails(window(head), window(tail))).toEqual({
      title: null,
      author: null,
    });
  });

  it('caps the windows the reader reads', () => {
    // The cap is the contract the reader keeps (book-reader.ts); the scan
    // itself never sees more than one window.
    expect(MAX_PDF_SCAN_WINDOW_BYTES).toBe(512 * 1024);
  });
});