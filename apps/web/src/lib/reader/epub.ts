import { unzipSync, type UnzipFileInfo } from 'fflate';
import { UnreadableBookError } from './unreadable-book-error';

/**
 * Reads the parts of an EPUB (#440). Everything in it is content from outside:
 * nothing here puts any of it into a page. `epub-content.ts` does that.
 */

export interface EpubChapter {
  /** Within the book. */
  path: string;
  /** How large it is, for how far into the book a place is. */
  weight: number;
}

export interface EpubTocEntry {
  label: string;
  depth: number;
  chapter: number;
  /** The id of an element in the chapter. */
  fragment: string | null;
}

export interface Epub {
  chapters: readonly EpubChapter[];
  toc: readonly EpubTocEntry[];
  /** Null when the book has no such file. */
  text(path: string): string | null;
  /** The chapter as a document that belongs to no page, so nothing in it runs or loads. */
  document(path: string): Document | null;
  image(path: string): Blob | null;
}

/** More than any real chapter or picture; what claims to be larger is an attack or damaged. */
const MAX_FILE_BYTES = 128 * 1024 * 1024;

const CHAPTER_TYPES = new Set([
  'application/xhtml+xml',
  'text/html',
  'application/xml',
  'text/xml',
  'image/svg+xml',
]);

const IMAGE_TYPES: Record<string, string> = {
  avif: 'image/avif',
  bmp: 'image/bmp',
  gif: 'image/gif',
  jpeg: 'image/jpeg',
  jpg: 'image/jpeg',
  png: 'image/png',
  svg: 'image/svg+xml',
  webp: 'image/webp',
};

/** Scrambled fonts are no copy protection, and the reader has its own fonts. */
const FONT_SCRAMBLING = new Set([
  'http://www.idpf.org/2008/embedding',
  'http://ns.adobe.com/pdf/enc#RC',
]);

const BOOK = 'http://book.invalid/';

/** Where a link in a file of the book leads; null when that is outside the book. */
export function resolveInBook(
  from: string,
  href: string,
): { path: string; fragment: string | null } | null {
  try {
    const base = new URL(from.split('/').map(encodeURIComponent).join('/'), BOOK);
    const url = new URL(href.trim(), base);
    if (!url.href.startsWith(BOOK)) return null;
    const fragment = decodeURIComponent(url.hash.slice(1));
    return {
      path: decodeURIComponent(url.pathname.slice(1)),
      fragment: fragment === '' ? null : fragment,
    };
  } catch {
    return null;
  }
}

function decode(bytes: Uint8Array): string {
  const start = new TextDecoder('latin1').decode(bytes.subarray(0, 200));
  const declared = /^\s*<\?xml[^>]*encoding=["']([\w.-]+)["']/.exec(start)?.[1];
  let encoding = declared ?? 'utf-8';
  if (start.startsWith('\u00ff\u00fe')) encoding = 'utf-16le';
  if (start.startsWith('\u00fe\u00ff')) encoding = 'utf-16be';
  try {
    return new TextDecoder(encoding).decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes);
  }
}

const XML_ENTITIES = new Set(['amp', 'lt', 'gt', 'quot', 'apos']);

/** XML knows five entities, but books use those of HTML, such as `&nbsp;`. */
function replaceEntities(text: string): string {
  const parser = new DOMParser();
  const known = new Map<string, string>();
  return text.replace(/&([a-z][a-z0-9]{1,31});/gi, (entity, name: string) => {
    if (XML_ENTITIES.has(name)) return entity;
    let value = known.get(name);
    if (value === undefined) {
      value = parser.parseFromString(entity, 'text/html').body.textContent;
      known.set(name, value);
    }
    // Unknown ones would make the whole chapter unreadable.
    return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;');
  });
}

const XHTML = 'http://www.w3.org/1999/xhtml';

/** Null when it is not well-formed, or a web page whose elements would not count as HTML. */
function parseXml(text: string): Document | null {
  const xml = new DOMParser().parseFromString(text, 'application/xhtml+xml');
  if (xml.getElementsByTagName('parsererror').length > 0) return null;
  const { localName, namespaceURI } = xml.documentElement;
  const isPage = localName.toLowerCase() === 'html';
  return isPage && (localName !== 'html' || namespaceURI !== XHTML) ? null : xml;
}

export function parseMarkup(text: string): Document {
  const source = replaceEntities(text);
  return (
    parseXml(source) ??
    // Some books leave out the namespace. As XML, `<a id="x"/>` still ends where it should.
    parseXml(source.replace(/<html(?=[\s>])/, `<html xmlns="${XHTML}"`)) ??
    // Not well-formed, as many books are in places. HTML forgives that.
    new DOMParser().parseFromString(text, 'text/html')
  );
}

const elements = (parent: Document | Element, name: string): Element[] => [
  ...parent.getElementsByTagNameNS('*', name),
];

const childrenNamed = (parent: Element, name: string): Element[] =>
  [...parent.children].filter(({ localName }) => localName === name);

const words = (text: string | null): string[] => (text ?? '').split(/\s+/);

const plainText = (element: Element | undefined): string =>
  (element?.textContent ?? '').replace(/\s+/g, ' ').trim();

interface TocLink {
  label: string;
  depth: number;
  href: string | null;
}

/** The contents of an EPUB 3: nested lists of links. */
function navLinks(list: Element, depth: number): TocLink[] {
  return childrenNamed(list, 'li').flatMap((item) => {
    const own = [...item.children].find(
      ({ localName }) => localName === 'a' || localName === 'span',
    );
    const entry = {
      label: plainText(own),
      depth,
      href: own?.localName === 'a' ? own.getAttribute('href') : null,
    };
    return [entry, ...childrenNamed(item, 'ol').flatMap((inner) => navLinks(inner, depth + 1))];
  });
}

/** The contents of an EPUB 2. */
function ncxLinks(parent: Element, depth: number): TocLink[] {
  return childrenNamed(parent, 'navPoint').flatMap((point) => [
    {
      label: plainText(childrenNamed(point, 'navLabel')[0]),
      depth,
      href: childrenNamed(point, 'content')[0]?.getAttribute('src') ?? null,
    },
    ...ncxLinks(point, depth + 1),
  ]);
}

interface ManifestItem {
  path: string;
  type: string;
  properties: string[];
}

export function openEpub(bytes: Uint8Array): Epub {
  const files = new Map<string, UnzipFileInfo>();
  try {
    unzipSync(bytes, {
      filter(file) {
        files.set(file.name, file);
        return false;
      },
    });
  } catch {
    throw new UnreadableBookError('damaged');
  }
  // Made on systems that take "Text" and "text" for the same folder.
  const byLowerCase = new Map([...files.keys()].map((name) => [name.toLowerCase(), name]));
  const nameOf = (path: string): string | undefined =>
    files.has(path) ? path : byLowerCase.get(path.toLowerCase());

  function read(path: string): Uint8Array<ArrayBuffer> | null {
    const name = nameOf(path);
    if (name === undefined || files.get(name)!.originalSize > MAX_FILE_BYTES) return null;
    try {
      const found = unzipSync(bytes, { filter: (file) => file.name === name });
      return (found[name] as Uint8Array<ArrayBuffer> | undefined) ?? null; // eslint-disable-line security/detect-object-injection -- a name from the archive, in what was read from it
    } catch {
      return null;
    }
  }
  function text(path: string): string | null {
    const content = read(path);
    return content === null ? null : decode(content);
  }
  function document(path: string): Document | null {
    const content = text(path);
    return content === null ? null : parseMarkup(content);
  }

  const encryption = document('META-INF/encryption.xml');
  const isProtected =
    encryption !== null &&
    elements(encryption, 'EncryptedData').some((data) => {
      const method = childrenNamed(data, 'EncryptionMethod')[0]?.getAttribute('Algorithm');
      return !FONT_SCRAMBLING.has(method ?? '');
    });
  if (isProtected) throw new UnreadableBookError('protected');

  const container = document('META-INF/container.xml');
  const packagePath =
    (container && elements(container, 'rootfile')[0]?.getAttribute('full-path')) ??
    [...files.keys()].find((name) => name.toLowerCase().endsWith('.opf'));
  const opf = packagePath === undefined ? null : document(packagePath);
  if (packagePath === undefined || opf === null) throw new UnreadableBookError('damaged');

  const manifest = new Map<string, ManifestItem>();
  for (const item of elements(opf, 'item')) {
    const id = item.getAttribute('id');
    const target = resolveInBook(packagePath, item.getAttribute('href') ?? '');
    if (id === null || target === null) continue;
    manifest.set(id, {
      path: nameOf(target.path) ?? target.path,
      type: (item.getAttribute('media-type') ?? '').toLowerCase(),
      properties: words(item.getAttribute('properties')),
    });
  }

  const chapters: EpubChapter[] = [];
  const chapterOf = new Map<string, number>();
  for (const reference of elements(opf, 'itemref')) {
    const item = manifest.get(reference.getAttribute('idref') ?? '');
    const file = item && files.get(item.path);
    if (!item || !file || !CHAPTER_TYPES.has(item.type) || chapterOf.has(item.path)) continue;
    chapterOf.set(item.path, chapters.length);
    chapters.push({ path: item.path, weight: Math.max(file.originalSize, 1) });
  }
  if (chapters.length === 0) throw new UnreadableBookError('damaged');

  function readToc(): EpubTocEntry[] {
    const items = [...manifest.values()];
    const spineToc = elements(opf!, 'spine')[0]?.getAttribute('toc') ?? '';
    const nav = items.find(({ properties }) => properties.includes('nav'));
    const ncx =
      manifest.get(spineToc) ?? items.find(({ type }) => type === 'application/x-dtbncx+xml');
    const sources: [ManifestItem | undefined, (source: Document) => TocLink[]][] = [
      [
        nav,
        (source) => {
          const navs = elements(source, 'nav');
          const isToc = (element: Element) =>
            [...element.attributes].some(
              ({ localName, value }) =>
                (localName === 'type' || localName === 'epub:type') && words(value).includes('toc'),
            );
          const list = (navs.find(isToc) ?? navs[0])?.getElementsByTagNameNS('*', 'ol')[0];
          return list === undefined ? [] : navLinks(list, 0);
        },
      ],
      [
        ncx,
        (source) => {
          const map = elements(source, 'navMap')[0];
          return map === undefined ? [] : ncxLinks(map, 0);
        },
      ],
    ];
    for (const [item, linksOf] of sources) {
      const source = item && document(item.path);
      if (!item || !source) continue;
      const links = linksOf(source);
      const entries = links.flatMap(({ label, depth, href }, index): EpubTocEntry[] => {
        // A heading without a link of its own opens what comes first below it.
        const next = links.slice(index).find((link, i) => link.href !== null && (i === 0 || link.depth > depth));
        const target = resolveInBook(item.path, href ?? next?.href ?? '');
        const chapter = target && chapterOf.get(nameOf(target.path) ?? '');
        if (label === '' || target === null || chapter == null) return [];
        return [{ label, depth, chapter, fragment: target.fragment }];
      });
      if (entries.length > 0) return entries;
    }
    return [];
  }

  return {
    chapters,
    toc: readToc(),
    text,
    document,
    image(path) {
      const type = IMAGE_TYPES[path.split('.').at(-1)?.toLowerCase() ?? ''];
      const content = type === undefined ? null : read(path);
      return content === null ? null : new Blob([content], { type });
    },
  };
}
