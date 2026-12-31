import { describe, expect, it } from 'vitest';
import { hasOpfFacts, parseContainerXml, parseOpf, parseOpfCover } from './opf.js';

/**
 * The OPF package document reader (M25, issue #643): the textual scan in
 * the NFO posture (#640) — no DTD machinery, only the five XML entities,
 * malformed markup never throws. A Calibre-shaped package document is the
 * issue's own case: creators under `opf:role="aut"`, the ISBN under
 * `dc:identifier`, the date ISO-shaped.
 */

function opf(body: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>\n<package version="3.0" xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf">\n<metadata>\n${body}\n</metadata>\n</package>`;
}

describe('parseOpf', () => {
  it('reads the facts a Calibre-shaped package document carries', () => {
    const facts = parseOpf(
      opf([
        '<dc:title>Dune</dc:title>',
        '<dc:creator opf:file-as="Herbert, Frank" opf:role="aut">Frank Herbert</dc:creator>',
        '<dc:contributor opf:role="aut">Someone Else</dc:contributor>',
        '<dc:identifier opf:scheme="UUID">uuid:5311a02b</dc:identifier>',
        '<dc:identifier opf:scheme="ISBN">978-0441013593</dc:identifier>',
        '<dc:language>en</dc:language>',
        '<dc:publisher>Ace Books</dc:publisher>',
        '<dc:date>1965-01-01T00:00:00+00:00</dc:date>',
      ].join('\n')),
    );
    expect(facts).toEqual({
      title: 'Dune',
      authors: ['Frank Herbert'],
      isbn10: null,
      isbn13: '9780441013593',
      language: 'en',
      series: null,
      publisher: 'Ace Books',
      year: 1965,
    });
  });

  it('takes the creators with no role and the aut role, and leaves the rest', () => {
    const facts = parseOpf(
      opf([
        '<dc:creator>Frank Herbert</dc:creator>',
        '<dc:creator opf:role="aut">Brian Herbert</dc:creator>',
        '<dc:creator opf:role="trl">The Indexer</dc:creator>',
        '<dc:creator opf:role="AUT">Kurt Rajsic</dc:creator>',
      ].join('\n')),
    );
    // Document order; a role other than "aut" names a contributor.
    expect(facts.authors).toEqual(['Frank Herbert', 'Brian Herbert', 'Kurt Rajsic']);
  });

  it('normalizes the ISBNs an identifier carries', () => {
    expect(parseOpf(opf('<dc:identifier>978-0-441-01359-3</dc:identifier>')).isbn13).toBe(
      '9780441013593',
    );
    expect(parseOpf(opf('<dc:identifier>0441013597</dc:identifier>')).isbn10).toBe('0441013597');
    // A check digit that does not add up is no ISBN (#643 review point 8).
    expect(parseOpf(opf('<dc:identifier>0441013593</dc:identifier>')).isbn10).toBeNull();
    // A check digit may be an X; normalization uppercases it.
    expect(parseOpf(opf('<dc:identifier>080442957x</dc:identifier>')).isbn10).toBe('080442957X');
    // A UUID or a URI never matches the shapes, and the bare ISBN a
    // converter writes after it still lands.
    expect(
      parseOpf(
        opf(
          '<dc:identifier>urn:uuid:5311a02b-93b5-4c5f</dc:identifier><dc:identifier>9780441013593</dc:identifier>',
        ),
      ).isbn13,
    ).toBe('9780441013593');
    expect(parseOpf(opf('<dc:identifier>12345</dc:identifier>')).isbn10).toBeNull();
  });

  it('reads the ISBN an identifier label carries', () => {
    // #643 review point 2: pandoc and the EPUB identifiers write the label
    // with the digits — urn:isbn:, isbn: and "ISBN " all answer.
    expect(
      parseOpf(opf('<dc:identifier>urn:isbn:9780441013593</dc:identifier>')).isbn13,
    ).toBe('9780441013593');
    expect(parseOpf(opf('<dc:identifier>isbn:9780441013593</dc:identifier>')).isbn13).toBe(
      '9780441013593',
    );
    expect(parseOpf(opf('<dc:identifier>ISBN 9780441013593</dc:identifier>')).isbn13).toBe(
      '9780441013593',
    );
    expect(parseOpf(opf('<dc:identifier>urn:ISBN:0441013597</dc:identifier>')).isbn10).toBe(
      '0441013597',
    );
  });

  it('refuses ISBNs that do not verify', () => {
    // #643 review point 8: a made-up ISBN links files to the wrong book.
    // The all-zero run passes the arithmetic — the 978/979 prefix rule
    // refuses it, and the ISBN-10's own all-zero run is refused outright.
    expect(parseOpf(opf('<dc:identifier>0000000000000</dc:identifier>')).isbn13).toBeNull();
    expect(parseOpf(opf('<dc:identifier>0000000000</dc:identifier>')).isbn10).toBeNull();
    // A 13-digit value that does not start 978/979 is no ISBN-13 — even
    // with a check digit that adds up.
    expect(parseOpf(opf('<dc:identifier>9770441013594</dc:identifier>')).isbn13).toBeNull();
    // A check digit that does not add up is no ISBN.
    expect(parseOpf(opf('<dc:identifier>9780441013594</dc:identifier>')).isbn13).toBeNull();
    expect(parseOpf(opf('<dc:identifier>0441013594</dc:identifier>')).isbn10).toBeNull();
    // A 979 start is bookland too, and verifies the same way.
    expect(parseOpf(opf('<dc:identifier>9791090636071</dc:identifier>')).isbn13).toBe(
      '9791090636071',
    );
  });

  it('keeps the first ISBN each column sees', () => {
    const facts = parseOpf(
      opf('<dc:identifier>9780441013593</dc:identifier><dc:identifier>9781234567897</dc:identifier>'),
    );
    expect(facts.isbn13).toBe('9780441013593');
  });

  it('fills what the identifier left out from the calibre meta', () => {
    const facts = parseOpf(
      opf(
        '<dc:identifier>0441013597</dc:identifier><meta name="calibre:isbn">9780441013593</meta>',
      ),
    );
    expect(facts.isbn10).toBe('0441013597');
    expect(facts.isbn13).toBe('9780441013593');
    // A value already tracked stays — the meta never writes over it.
    const kept = parseOpf(
      opf('<dc:identifier>9780441013593</dc:identifier><meta name="calibre:isbn">9781234567897</meta>'),
    );
    expect(kept.isbn13).toBe('9780441013593');
  });

  it('reads the series from the calibre meta', () => {
    const facts = parseOpf(opf('<meta name="calibre:series">Dune</meta>'));
    expect(facts.series).toBe('Dune');
    expect(hasOpfFacts(facts)).toBe(false);
  });

  it('reads the series and ISBN Calibre writes as content attributes', () => {
    // #643 review: Calibre writes <meta name="calibre:series"
    // content="Dune"/> — a self-closing tag whose text is empty, and a
    // scan that reads only text between tags misses it.
    const facts = parseOpf(
      opf(
        '<meta name="calibre:series" content="Dune"/><meta name="calibre:isbn" content="9780441013593"/>',
      ),
    );
    expect(facts.series).toBe('Dune');
    expect(facts.isbn13).toBe('9780441013593');
    // The text wins when both are there.
    const both = parseOpf(opf('<meta name="calibre:series" content="Wrong">Dune</meta>'));
    expect(both.series).toBe('Dune');
  });

  it.each([
    ['2011-09-27', 2011],
    ['2011', 2011],
    ['January 1938', 1938],
  ])('reads the year from the date "%s"', (date, year) => {
    expect(parseOpf(opf(`<dc:date>${date}</dc:date>`)).year).toBe(year);
  });

  it('reads nothing from a digit run that is not a year', () => {
    expect(parseOpf(opf('<dc:date>1665</dc:date>')).year).toBeNull();
    expect(parseOpf(opf('<dc:date>20119</dc:date>')).year).toBeNull();
    expect(parseOpf(opf('<dc:date>not a date</dc:date>')).year).toBeNull();
  });

  it('keeps the first date', () => {
    const facts = parseOpf(opf('<dc:date>1965</dc:date><dc:date>2001</dc:date>'));
    expect(facts.year).toBe(1965);
  });

  it('keeps the first non-empty occurrence of each', () => {
    const facts = parseOpf(
      opf('<dc:title></dc:title><dc:title>Dune</dc:title><dc:title>Messiah</dc:title>'),
    );
    expect(facts.title).toBe('Dune');
  });

  it('decodes the five entities and leaves the rest as written', () => {
    const facts = parseOpf(
      opf('<dc:title>A &amp; B &lt;C&gt; &quot;D&quot; &apos;E&apos; &amp;lt; &foo;</dc:title>'),
    );
    expect(facts.title).toBe('A & B <C> "D" \'E\' &lt; &foo;');
  });

  it('decodes the numeric character references conversion tools write', () => {
    // #643 review: "Ender&#8217;s Game" searched as written matches
    // nothing — the reference decodes, like the PDF reader's XMP decode.
    expect(parseOpf(opf('<dc:title>Ender&#8217;s Game</dc:title>')).title).toBe('Ender\u2019s Game');
    expect(parseOpf(opf('<dc:title>&#x2019;Dune&#x2019;</dc:title>')).title).toBe('\u2019Dune\u2019');
    // A code point no string can hold says nothing, not garbage.
    expect(parseOpf(opf('<dc:title>A&#x110000;B</dc:title>')).title).toBe('AB');
    // &amp; still decodes last: "&amp;#8217;" is the literal text, and the
    // numeric pass ran before it, so nothing decodes twice.
    expect(parseOpf(opf('<dc:title>&amp;#8217;</dc:title>')).title).toBe('&#8217;');
  });

  it('strips CDATA sections', () => {
    expect(parseOpf(opf('<dc:title><![CDATA[Dune]]></dc:title>')).title).toBe('Dune');
  });

  it('never throws on malformed markup', () => {
    for (const body of [
      '<dc:title',
      '<dc:title>Dune',
      '<<<<>>>>',
      '<dc:title>Dune</dc:creator>',
      '</dc:title>',
      '<dc:creator>Dune</dc:title>',
      '<dc:title><dc:title>Nested</dc:title>',
    ]) {
      expect(() => parseOpf(opf(body))).not.toThrow();
    }
    // An unclosed element says nothing — the scan reports well-formed tags.
    expect(parseOpf(opf('<dc:title>Dune')).title).toBeNull();
  });

  it('answers all-null for a body that says nothing', () => {
    const facts = parseOpf(opf(''));
    expect(facts).toEqual({
      title: null,
      authors: [],
      isbn10: null,
      isbn13: null,
      language: null,
      series: null,
      publisher: null,
      year: null,
    });
    expect(hasOpfFacts(facts)).toBe(false);
  });
});

describe('hasOpfFacts', () => {
  it('counts a matchable fact', () => {
    expect(hasOpfFacts(parseOpf(opf('<dc:title>Dune</dc:title>')))).toBe(true);
    expect(hasOpfFacts(parseOpf(opf('<dc:creator>Frank Herbert</dc:creator>')))).toBe(true);
    expect(hasOpfFacts(parseOpf(opf('<dc:identifier>9780441013593</dc:identifier>')))).toBe(true);
    expect(hasOpfFacts(parseOpf(opf('<dc:date>1965</dc:date>')))).toBe(true);
  });

  it('counts language, series and publisher as no facts', () => {
    // #640's rule, narrowed to what #643 matches on: a sidecar carrying
    // only these falls through to the next candidate.
    const facts = parseOpf(
      opf(
        '<dc:language>en</dc:language><meta name="calibre:series">Dune</meta><dc:publisher>Ace</dc:publisher>',
      ),
    );
    expect(hasOpfFacts(facts)).toBe(false);
  });
});

describe('parseContainerXml', () => {
  it('points at the package document', () => {
    expect(
      parseContainerXml(
        '<container version="1.0"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
      ),
    ).toBe('OEBPS/content.opf');
    expect(parseContainerXml("<container><rootfile full-path='OEBPS/content.opf'/></container>")).toBe(
      'OEBPS/content.opf',
    );
  });

  it('answers null without a usable rootfile', () => {
    expect(parseContainerXml('<container><rootfiles/></container>')).toBeNull();
    expect(parseContainerXml('<container><rootfile media-type="x"/></container>')).toBeNull();
    expect(parseContainerXml('<container><rootfile full-path=""/></container>')).toBeNull();
  });

  it('keeps the first rootfile', () => {
    expect(
      parseContainerXml('<container><rootfile full-path="a.opf"/><rootfile full-path="b.opf"/></container>'),
    ).toBe('a.opf');
  });

  it('skips an empty or malformed full-path and goes on', () => {
    // The old pattern's `+` skipped an empty value and landed on the next
    // rootfile; the hand scan keeps that posture (#643 review).
    expect(
      parseContainerXml('<container><rootfile full-path=""/><rootfile full-path="b.opf"/></container>'),
    ).toBe('b.opf');
    // A word character before the name is its tail — not the attribute.
    expect(parseContainerXml('<container><rootfile xfull-path="a.opf"/></container>')).toBeNull();
    // A dash is not a word character: the old pattern's \b matched through
    // it, and the hand scan mirrors that posture.
    expect(
      parseContainerXml('<container><rootfile data-full-path="a.opf"/></container>'),
    ).toBe('a.opf');
  });

  it('scans a 4MB container full of <rootfile tags in one pass', () => {
    // The review measured 256KB at 1.6s — quadratic — and the module allows
    // 4MB. The hand scan is one pass at any size (#643 review).
    const tag = '<rootfile ';
    const noise = tag.repeat(Math.floor((4 * 1024 * 1024) / tag.length));
    const started = Date.now();
    expect(parseContainerXml(noise)).toBeNull();
    const elapsed = Date.now() - started;
    expect(elapsed).toBeLessThan(5000);
  }, 30_000);
});

describe('parseOpfCover (#644)', () => {
  const page = '<item id="cover" href="cover.xhtml" media-type="application/xhtml+xml"/>';
  const other = '<item id="p1" href="p1.jpg" media-type="image/jpeg"/>';

  it('takes the picture that EPUB 3 marks, then the one that EPUB 2 names', () => {
    const marked = '<item id="x" properties="svg cover-image" href="x.png" media-type="image/png"/>';
    const named = '<item id="y" href="a&amp;b.jpg" media-type="image/jpeg"/>';
    const meta = '<meta content="y" name="cover"/>';
    expect(parseOpfCover(opf(meta + page + other + named + marked))).toBe('x.png');
    expect(parseOpfCover(opf(meta + page + other + named))).toBe('a&b.jpg');
  });

  it('takes a picture that is only called "cover", and never a page', () => {
    const called = '<opf:item id="cover-image" href="c.jpg" media-type="image/jpeg"/>';
    expect(parseOpfCover(opf(page + other + called))).toBe('c.jpg');
    expect(parseOpfCover(opf(page + other))).toBeNull();
    expect(parseOpfCover(opf(`<meta name="cover" content="cover"/>${page}`))).toBeNull();
  });
});
