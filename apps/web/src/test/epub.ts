import { strToU8, zipSync } from 'fflate';

export const xhtml = (body: string, head = '') =>
  `<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head>${head}</head><body>${body}</body></html>`;

const CONTAINER =
  '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/book.opf"/></rootfiles></container>';

/**
 * An EPUB with these files in its folder "OEBPS". The chapters are the .xhtml
 * files, in the order given; "nav.xhtml" and "toc.ncx" are its contents.
 */
export function epubFixture(
  files: Record<string, string | Uint8Array>,
  more: Record<string, string> = {},
): Uint8Array {
  const names = Object.keys(files);
  const typeOf = (name: string) =>
    name.endsWith('.ncx') ? 'application/x-dtbncx+xml' : 'application/xhtml+xml';
  const items = names.filter((name) => /\.(?:xhtml|ncx)$/.test(name));
  const opf = `<package xmlns="http://www.idpf.org/2007/opf"><manifest>${items
    .map(
      (name, index) =>
        `<item id="i${index}" href="${encodeURI(name)}" media-type="${typeOf(name)}"${name === 'nav.xhtml' ? ' properties="nav"' : ''}/>`,
    )
    .join('')}</manifest><spine>${items
    .map((name, index) => (name === 'nav.xhtml' || name.endsWith('.ncx') ? '' : `<itemref idref="i${index}"/>`))
    .join('')}</spine></package>`;
  const all = {
    'META-INF/container.xml': CONTAINER,
    'OEBPS/book.opf': opf,
    ...Object.fromEntries(names.map((name) => [`OEBPS/${name}`, files[name]!])), // eslint-disable-line security/detect-object-injection -- the names of the test's own files
    ...more,
  };
  return zipSync(
    Object.fromEntries(
      Object.entries(all).map(([name, content]) => [
        name,
        typeof content === 'string' ? strToU8(content) : content,
      ]),
    ),
  );
}
