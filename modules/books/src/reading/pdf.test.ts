import { describe, expect, it } from 'vitest';
import { MAX_PDF_SCAN_WINDOW_BYTES, parsePdfDetails } from './pdf.js';

/**
 * The PDF details scan (M25, issue #643): the /Info dictionary and the XMP
 * packet, read from the two bounded windows, with the usability gate the
 * issue names — a placeholder ("Microsoft Word - final2") names nothing,
 * and a wrong name is worse than the path's name. The /Info dictionary is
 * read only from the object the trailer names (#643 review: /Title is also
 * a bookmark's key), and every scan inside a window is one pass — the
 * timing tests measure the review's own attack inputs at full size.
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

/** The /Info dictionary as an object — what the trailer's /Info names. */
function infoObject(body: string): string {
  return `1 0 obj\n<< ${body} >>\nendobj\n`;
}

/** The trailer that names object 1 as the /Info dictionary. */
const TRAILER = 'trailer\n<< /Size 2 /Info 1 0 R >>\nstartxref\n0\n%%EOF\n';

describe('parsePdfDetails', () => {
  it('answers null when the head is not a PDF at all', () => {
    expect(parsePdfDetails(window('PK\u0003\u0004junk'), window('PK\u0003\u0004junk'))).toBeNull();
    expect(parsePdfDetails(new Uint8Array(0), new Uint8Array(0))).toBeNull();
    expect(parsePdfDetails(window('%PDF'), window('%PDF'))).toBeNull();
  });

  it('reads the /Info dictionary from the head window', () => {
    const head = `${PDF}${infoObject(info('Dune', 'Frank Herbert'))}`;
    expect(parsePdfDetails(window(head), window(TRAILER))).toEqual({
      title: 'Dune',
      author: 'Frank Herbert',
    });
  });

  it('reads the /Info from the tail window when the head carries none', () => {
    const head = `${PDF}stream data\n`;
    const tail = `${infoObject(info('Dune', 'Frank Herbert'))}${TRAILER}`;
    expect(parsePdfDetails(window(head), window(tail))).toEqual({
      title: 'Dune',
      author: 'Frank Herbert',
    });
  });

  it('prefers the head window over the tail', () => {
    const head = `${PDF}${infoObject(info('Head Title', null))}`;
    const tail = `${infoObject(info('Tail Title', null))}${TRAILER}`;
    expect(parsePdfDetails(window(head), window(tail))?.title).toBe('Head Title');
  });

  it('reads the /Info from the head window when the tail names none', () => {
    // The linearized PDF (#707 second review, point 4, and #713 review,
    // point 3): saved for fast web view, the /Info-naming trailer sits at
    // the file's START and the file-end trailer names none. A file within
    // one scan window is the same text in both windows — reading the
    // window's last trailer alone missed the title on every small file,
    // and the walk back to the trailer that names /Info is what answers.
    const whole =
      `${PDF}${infoObject(info('Dune', 'Frank Herbert'))}${TRAILER}` +
      'xref\ntrailer\n<< /Size 2 >>\nstartxref\n0\n%%EOF\n';
    expect(parsePdfDetails(window(whole), window(whole))).toEqual({
      title: 'Dune',
      author: 'Frank Herbert',
    });
  });

  it('keeps the tail trailer over the head when both name /Info', () => {
    // The incremental update (#707 second review, point 4): the trailer at
    // the end rewrites the /Info, so it wins even though the head carries
    // a trailer of its own — the head's turn is only for a tail that names
    // no /Info at all.
    const head =
      `${PDF}1 0 obj\n${info('Head Title', null)}\nendobj\n` +
      'trailer\n<< /Size 2 /Info 1 0 R >>\nstartxref\n10\n%%EOF\n';
    const tail =
      `2 0 obj\n${info('Tail Title', null)}\nendobj\n` +
      'trailer\n<< /Size 3 /Info 2 0 R >>\nstartxref\n20\n%%EOF\n';
    expect(parsePdfDetails(window(head), window(tail))?.title).toBe('Tail Title');
  });

  it('reads /Title only from the object the trailer names', () => {
    // The bookmark case (#643 review): /Title is also a bookmark's key, so
    // the outline dictionaries that carry it name nothing — the object the
    // trailer points at is the only one that answers.
    const head =
      `${PDF}1 0 obj\n<< /Type /Outlines /Title (Cover) >>\nendobj\n` +
      `2 0 obj\n${info('Dune', 'Frank Herbert')}\nendobj\n`;
    const tail = 'trailer\n<< /Info 2 0 R >>\nstartxref\n0\n%%EOF\n';
    expect(parsePdfDetails(window(head), window(tail))).toEqual({
      title: 'Dune',
      author: 'Frank Herbert',
    });
    // And with no trailer at all, no /Title answers — a bookmark's title is
    // not the document's.
    expect(parsePdfDetails(window(head), window(head))).toEqual({ title: null, author: null });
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
    const head = `${PDF}${infoObject(info('Microsoft Word - final2', null))}`;
    const tailWith = (title: string) => `${infoObject(info(title, null))}${TRAILER}`;
    expect(
      parsePdfDetails(window(head), window(tailWith('Microsoft Word - final2'))),
    ).toEqual({ title: null, author: null });
    expect(parsePdfDetails(window(head), window(tailWith('Untitled')))).toEqual({
      title: null,
      author: null,
    });
    // The placeholder falls past to the next candidate — the tail's real one.
    expect(parsePdfDetails(window(head), window(tailWith('Dune')))?.title).toBe('Dune');
  });

  it('rejects a name holding control characters', () => {
    // The octal escapes decode to \x01 and \x7f — the usability gate's range.
    const full = `${PDF}${infoObject(info('Dune\\001', 'Frank Herbert'))}${TRAILER}`;
    expect(parsePdfDetails(window(full), window(full))).toEqual({
      title: null,
      author: 'Frank Herbert',
    });
    const over = `${PDF}${infoObject(info('Dune\\177', null))}${TRAILER}`;
    expect(parsePdfDetails(window(over), window(over))?.title).toBeNull();
  });

  it('decodes hex strings, UTF-16BE included', () => {
    // FEFF is the UTF-16BE BOM; D-u-n-e follows.
    const utf16 = `${PDF}${infoObject('/Title <FEFF00440075006E0065>')}${TRAILER}`;
    expect(parsePdfDetails(window(utf16), window(utf16))?.title).toBe('Dune');
    const plain = `${PDF}${infoObject('/Title <44756E65>')}${TRAILER}`;
    expect(parsePdfDetails(window(plain), window(plain))?.title).toBe('Dune');
  });

  it('decodes the escapes and nested parens a literal can hold', () => {
    const head = `${PDF}${infoObject('/Title ((Nested) \\(Escaped\\) \\\\) /Author (Dun\\145)')}${TRAILER}`;
    expect(parsePdfDetails(window(head), window(head))).toEqual({
      title: '(Nested) (Escaped) \\',
      author: 'Dune',
    });
  });

  it('vanishes a line continuation', () => {
    const head = `${PDF}${infoObject('/Title (Dune\\\nMessiah)')}${TRAILER}`;
    expect(parsePdfDetails(window(head), window(head))?.title).toBe('DuneMessiah');
  });

  it('skips an unterminated literal and goes on', () => {
    // The object's /Title never closes: the capped walk answers nothing for
    // it, and the packet's title is what does (#643 review).
    const head = `${PDF}1 0 obj\n<< /Title (Dune`;
    const tail = `${TRAILER}<dc:title>Dune</dc:title>`;
    expect(parsePdfDetails(window(head), window(tail))).toEqual({
      title: 'Dune',
      author: null,
    });
  });

  it('resumes past an unclosed literal to a later key', () => {
    // The first /Title's literal never closes within the scan cap: the
    // resume goes past what was walked, and the later key still answers —
    // the old window scan walked this damage once per match (#643 review).
    const body = `/Title (Dune ${'x'.repeat(10000)} /Title (Messiah)`;
    const head = `${PDF}1 0 obj\n<< ${body} >>\n`; // no endobj: the region is capped
    expect(parsePdfDetails(window(head), window(TRAILER))?.title).toBe('Messiah');
  });

  it('does not mistake /Titles for /Title', () => {
    const head = `${PDF}${infoObject('/Titles (Wrong) /Title (Right)')}${TRAILER}`;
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
    const at = `${PDF}${infoObject(`/Title (${'a'.repeat(300)})`)}${TRAILER}`;
    expect(parsePdfDetails(window(at), window(at))?.title).toHaveLength(300);
    const over = `${PDF}${infoObject(`/Title (${'a'.repeat(301)})`)}${TRAILER}`;
    expect(parsePdfDetails(window(over), window(over))?.title).toBeNull();
  });

  it('answers both null for a PDF that says nothing', () => {
    const head = `${PDF}1 0 obj\n<< /Type /Catalog >>\nendobj\n`;
    expect(parsePdfDetails(window(head), window(TRAILER))).toEqual({
      title: null,
      author: null,
    });
    // A trailer naming an object that is not there says nothing either.
    const missing = 'trailer\n<< /Info 9 0 R >>\nstartxref\n0\n%%EOF\n';
    expect(parsePdfDetails(window(head), window(missing))).toEqual({
      title: null,
      author: null,
    });
  });

  it('reads title and author from different sources', () => {
    const head = `${PDF}${infoObject(info('Dune', null))}`;
    const tail = `${TRAILER}<dc:creator>Frank Herbert</dc:creator>\n`;
    expect(parsePdfDetails(window(head), window(tail))).toEqual({
      title: 'Dune',
      author: 'Frank Herbert',
    });
  });

  it('reads a title with non-ASCII through the latin1 window', () => {
    const head = `${PDF}${infoObject(info('Düne', null))}${TRAILER}`;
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

  it('scans a 512KB window full of /Title( keys in one pass', () => {
    // The review measured this input at 38.5s on 128KB — quadratic. The
    // window scan for /Title is gone (only the trailer's object is read)
    // and the literal walk is capped; the full-size window answers in a
    // flash (#643 review).
    const key = '/Title(';
    const noise = `${PDF}${key.repeat(Math.floor(MAX_PDF_SCAN_WINDOW_BYTES / key.length))}`;
    const started = Date.now();
    const details = parsePdfDetails(window(noise), window(noise));
    const elapsed = Date.now() - started;
    expect(details).toEqual({ title: null, author: null });
    expect(elapsed).toBeLessThan(5000);
  }, 30_000);

  it('walks an /Info object full of opening parens in one pass', () => {
    // The literal walk's cap: the object region is full of /Title( with no
    // closer, and the capped walk resumes past it instead of re-walking the
    // damage per match (#643 review).
    const head = `${PDF}1 0 obj\n<< ${'/Title('.repeat(2000)}`;
    const started = Date.now();
    const details = parsePdfDetails(window(head), window(TRAILER));
    const elapsed = Date.now() - started;
    expect(details).toEqual({ title: null, author: null });
    expect(elapsed).toBeLessThan(5000);
  }, 30_000);

  it('scans a 512KB window full of <dc:title opening tags in one pass', () => {
    // The review measured this input at 22s — the lazy-quantifier regex
    // walked the window once per start position. The hand scan is one pass.
    const tag = '<dc:title ';
    const noise = `${PDF}${tag.repeat(Math.floor(MAX_PDF_SCAN_WINDOW_BYTES / tag.length))}`;
    const started = Date.now();
    const details = parsePdfDetails(window(noise), window(noise));
    const elapsed = Date.now() - started;
    expect(details).toEqual({ title: null, author: null });
    expect(elapsed).toBeLessThan(5000);
  }, 30_000);

  // "trailers" and "trailerstartxre" also hold the start of "startxref": a
  // search for it on to the window's end took 18 s a window.
  it.each(['trailer\n', 'trailers', 'trailerstartxre'])('walks a 512KB window full of %j in one pass', (unit) => {
    // The backward walk (#713 review, point 3) reads every trailer's
    // region once, each capped by the trailer after it: a window that
    // names no /Info is bounded work whatever the keyword count.
    const noise = `${PDF}${unit.repeat(Math.floor(MAX_PDF_SCAN_WINDOW_BYTES / unit.length))}`;
    const started = Date.now();
    const details = parsePdfDetails(window(noise), window(noise));
    const elapsed = Date.now() - started;
    expect(details).toEqual({ title: null, author: null });
    expect(elapsed).toBeLessThan(2000);
  }, 30_000);

  it('caps the windows the reader reads', () => {
    // The cap is the contract the reader keeps (book-reader.ts); the scan
    // itself never sees more than one window.
    expect(MAX_PDF_SCAN_WINDOW_BYTES).toBe(512 * 1024);
  });
});