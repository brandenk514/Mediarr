import { describe, expect, it } from 'vitest';
import { epubFixture, xhtml } from '../../test/epub';
import { openEpub, resolveInBook } from './epub';

const NAV = (list: string) => xhtml(`<nav epub:type="landmarks"><ol><li><a href="a.xhtml">Cover</a></li></ol></nav><nav epub:type="toc"><ol>${list}</ol></nav>`);
const NCX = `<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/"><navMap><navPoint><navLabel><text>First</text></navLabel><content src="a.xhtml"/><navPoint><navLabel><text>Inner</text></navLabel><content src="b.xhtml#x"/></navPoint></navPoint></navMap></ncx>`;

describe('openEpub', () => {
  it('reads the chapters in order and the contents, with headings that have no link', () => {
    const book = openEpub(
      epubFixture({
        'a.xhtml': xhtml('<p>A</p>'),
        'text/b c.xhtml': xhtml('<p>B</p>'),
        'nav.xhtml': NAV(
          '<li><a href="a.xhtml">One &amp; <i>only</i></a></li><li><span>Part</span><ol><li><a href="text/b%20c.xhtml#s2">Two</a></li></ol></li><li><a href="gone.xhtml">Gone</a></li><li><a href="https://example.com/">Outside</a></li>',
        ),
      }),
    );
    expect(book.chapters.map(({ path }) => path)).toEqual(['OEBPS/a.xhtml', 'OEBPS/text/b c.xhtml']);
    expect(book.toc).toEqual([
      { label: 'One & only', depth: 0, chapter: 0, fragment: null },
      { label: 'Part', depth: 0, chapter: 1, fragment: 's2' },
      { label: 'Two', depth: 1, chapter: 1, fragment: 's2' },
    ]);
  });

  it('falls back to the contents of an EPUB 2', () => {
    const chapters = { 'a.xhtml': xhtml(''), 'b.xhtml': xhtml('') };
    expect(openEpub(epubFixture({ ...chapters, 'toc.ncx': NCX })).toc).toEqual([
      { label: 'First', depth: 0, chapter: 0, fragment: null },
      { label: 'Inner', depth: 1, chapter: 1, fragment: 'x' },
    ]);
    expect(openEpub(epubFixture(chapters)).toc).toEqual([]);
  });

  it('reads chapters that are not quite XML', () => {
    const book = openEpub(
      epubFixture({
        'a.xhtml': xhtml('<p>caf&eacute;&nbsp;&mdash; R&amp;D &bogus; 1 &LT; 2 &AMP; 3</p>'),
        'b.xhtml': '<html><body><p>one<br>two</body></html>',
        'c.xhtml': new Uint8Array([...'<?xml version="1.0" encoding="iso-8859-1"?><html xmlns="http://www.w3.org/1999/xhtml"><body>\u00e9</body></html>'].map((c) => c.charCodeAt(0))),
      }),
    );
    const text = (name: string) => book.document(`OEBPS/${name}`)!.documentElement.textContent;
    expect(text('a.xhtml')).toBe('café\u00a0— R&D &bogus; 1 < 2 & 3');
    // Still as XML: an entity must not break it.
    expect(book.document('OEBPS/a.xhtml')!.contentType).toBe('application/xhtml+xml');
    expect(text('b.xhtml')).toBe('onetwo');
    expect(text('c.xhtml')).toBe('é');
  });

  const encryption = (method: string) => ({
    'META-INF/encryption.xml': `<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:enc="http://www.w3.org/2001/04/xmlenc#"><enc:EncryptedData><enc:EncryptionMethod Algorithm="${method}"/></enc:EncryptedData></encryption>`,
  });
  it('tells a protected book from one that only scrambles its fonts, and from a damaged one', () => {
    const files = { 'a.xhtml': xhtml('') };
    const aes = encryption('http://www.w3.org/2001/04/xmlenc#aes128-cbc');
    expect(() => openEpub(epubFixture(files, aes))).toThrow(
      expect.objectContaining({ code: 'protected' }),
    );
    const fonts = encryption('http://www.idpf.org/2008/embedding');
    expect(openEpub(epubFixture(files, fonts)).chapters).toHaveLength(1);
    for (const bytes of [new Uint8Array([1, 2, 3]), epubFixture({}), epubFixture(files).slice(0, 300)]) {
      expect(() => openEpub(bytes)).toThrow(expect.objectContaining({ code: 'damaged' }));
    }
  });
});

describe('resolveInBook', () => {
  it.each([
    ['../img/a%20b.png', 'OEBPS/img/a b.png', null],
    ['#note', 'OEBPS/text/one.xhtml', 'note'],
    // Above the top is still in the book.
    ['../../../../etc/passwd', 'etc/passwd', null],
    ['/api/v1/auth/me', 'api/v1/auth/me', null],
  ])('%s', (href, path, fragment) => {
    expect(resolveInBook('OEBPS/text/one.xhtml', href)).toEqual({ path, fragment });
  });

  it.each(['https://example.com/a', '//example.com/a', 'javascript:alert(1)', 'data:text/html,x', 'mailto:a@b.c', 'http://['])(
    '%s leads out of the book',
    (href) => expect(resolveInBook('a.xhtml', href)).toBeNull(),
  );
});
