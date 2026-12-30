import { describe, expect, it } from 'vitest';
import { hasOpfFacts, parseContainerXml, parseOpf } from './opf.js';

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
    expect(parseOpf(opf('<dc:identifier>0441013593</dc:identifier>')).isbn10).toBe('0441013593');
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

  it('keeps the first ISBN each column sees', () => {
    const facts = parseOpf(
      opf('<dc:identifier>9780441013593</dc:identifier><dc:identifier>9781234567897</dc:identifier>'),
    );
    expect(facts.isbn13).toBe('9780441013593');
  });

  it('fills what the identifier left out from the calibre meta', () => {
    const facts = parseOpf(
      opf(
        '<dc:identifier>0441013593</dc:identifier><meta name="calibre:isbn">9780441013593</meta>',
      ),
    );
    expect(facts.isbn10).toBe('0441013593');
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
});