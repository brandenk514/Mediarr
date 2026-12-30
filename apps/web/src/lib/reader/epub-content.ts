/**
 * Puts a chapter of an EPUB into the reader's frame (#440). A book is a web page
 * from outside, so three things keep it from doing anything, each by itself:
 *
 * 1. the frame's `sandbox` has no `allow-scripts`, so nothing in it can run;
 * 2. the frame's Content-Security-Policy lets nothing in it reach a server;
 * 3. only the elements and attributes listed here get in. Links lose their
 *    address: the reader follows those within the book, and the others do nothing.
 *
 * The page may look into the frame, which is how the reader finds its place in
 * the text (`allow-same-origin`). Never add `allow-scripts` to that: a book
 * could then do whatever the user can.
 */
export const FRAME_SANDBOX = 'allow-same-origin';

/** The frame starts with this, before anything of the book is in it. */
export const FRAME_PAGE = `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src blob: data:; style-src 'unsafe-inline'"></head><body></body></html>`;

/** On links within the book: where they lead, for the reader. */
export const LINK_ATTRIBUTE = 'data-reader-link';

const HTML = 'http://www.w3.org/1999/xhtml';
const SVG = 'http://www.w3.org/2000/svg';
const MATHML = 'http://www.w3.org/1998/Math/MathML';

const set = (names: string) => new Set(names.split(' '));

const ELEMENTS: Record<string, ReadonlySet<string>> = {
  [HTML]: set(
    'a abbr address article aside b bdi bdo big blockquote br caption center cite code col colgroup dd del details dfn div dl dt em figcaption figure footer h1 h2 h3 h4 h5 h6 header hgroup hr i img ins kbd li main mark nav ol p pre q rp rt ruby s samp section small span strike strong sub summary sup table tbody td tfoot th thead time tr tt u ul var wbr',
  ),
  [SVG]: set(
    'svg g path rect circle ellipse line polyline polygon text tspan textPath defs linearGradient radialGradient stop clipPath mask pattern symbol use image title desc marker',
  ),
  [MATHML]: set(
    'math mrow mi mn mo ms mtext mspace mfrac msqrt mroot mstyle merror mpadded mphantom mfenced menclose msub msup msubsup munder mover munderover mmultiscripts mprescripts none mtable mtr mtd mlabeledtr semantics',
  ),
};

/** Left out with all that is in them; of other unknown elements, the text stays. */
const DROPPED = set(
  'script style head title template noscript iframe frame frameset object embed applet audio video source track canvas input select textarea datalist meta link base annotation annotation-xml foreignObject animate animateMotion animateTransform set handler',
);

const HTML_ATTRIBUTES = set(
  'alt width height colspan rowspan headers scope align valign start reversed value span datetime',
);
const COMMON_ATTRIBUTES = set('id class dir lang title style aria-label aria-hidden');
/** Both write a second address for the same thing. */
const SVG_LINKS = set('href xlink:href');

const ABSOLUTE_SIZES: Record<string, number> = {
  'xx-small': 0.5625,
  'x-small': 0.625,
  small: 0.8125,
  medium: 1,
  large: 1.125,
  'x-large': 1.5,
  'xx-large': 2,
};
const PIXELS_PER_UNIT: Record<string, number> = { px: 1, pt: 4 / 3, pc: 16, in: 96, cm: 37.8, mm: 3.78 };

/**
 * Text sizes in points or pixels would stay the same whatever the user picks,
 * so they become relative to the chosen size. Fixed line heights are for the
 * fixed sizes, and go.
 */
export function makeSizesRelative(css: string): string {
  return css
    .replace(
      /(font-size\s*:\s*)(?:([\d.]+)(px|pt|pc|in|cm|mm)\b|((?:xx-|x-)?(?:small|large)|medium)\b)/gi,
      (all, start: string, amount?: string, unit?: string, word?: string) => {
        const rem =
          word === undefined
            ? (Number(amount) * PIXELS_PER_UNIT[unit!.toLowerCase()]!) / 16
            : ABSOLUTE_SIZES[word.toLowerCase()]!;
        return Number.isFinite(rem) ? `${start}${Math.round(rem * 1000) / 1000}rem` : all;
      },
    )
    .replace(/line-height\s*:\s*[\d.]+(?:px|pt|pc|in|cm|mm)\b/gi, 'line-height: inherit');
}

export interface ChapterSource {
  /** An address for a picture of the book; null when there is none. */
  imageUrl(href: string): string | null;
  /** What to remember for a link; null when it leads out of the book. */
  link(href: string): string | null;
}

function copyAttributes(from: Element, to: Element, source: ChapterSource): void {
  const isHtml = from.namespaceURI === HTML;
  for (const { name, value } of [...from.attributes]) {
    const lower = name.toLowerCase();
    // Anything that names an address is handled by what it is for.
    if (lower.startsWith('on') || SVG_LINKS.has(lower)) continue;
    if (lower === 'style') {
      // An important style of an element would win over the reader's own.
      to.setAttribute('style', makeSizesRelative(value).replace(/!\s*important/gi, ''));
    } else if (lower === 'xml:lang') {
      if (!from.hasAttribute('lang')) to.setAttribute('lang', value);
    } else if (COMMON_ATTRIBUTES.has(lower)) {
      to.setAttribute(lower, value);
    } else if (isHtml ? HTML_ATTRIBUTES.has(lower) : /^[a-z][a-z\d-]*$/i.test(name)) {
      // Drawings may point at their own parts, such as `url(#gradient)`.
      if (!isHtml && /url\s*\(\s*["']?\s*[^#"'\s]/i.test(value)) continue;
      if (!isHtml && /^(?:src|action|formaction|data|altimg|definitionurl|cdgroup)$/.test(lower)) continue;
      to.setAttribute(name, value);
    }
  }
  if (!isHtml) {
    const href = from.getAttribute('href') ?? from.getAttributeNS('http://www.w3.org/1999/xlink', 'href');
    if (href === null) return;
    if (from.localName === 'image') {
      const url = source.imageUrl(href);
      if (url !== null) to.setAttribute('href', url);
    } else if (href.startsWith('#')) {
      to.setAttribute('href', href);
    }
    return;
  }
  if (from.localName === 'img') {
    const url = source.imageUrl(from.getAttribute('src') ?? '');
    if (url !== null) to.setAttribute('src', url);
  }
  if (from.localName === 'a') {
    // The way older books mark a place to link to.
    const name = from.getAttribute('name');
    if (name !== null && !from.id) to.id = name;
    const href = from.getAttribute('href');
    const link = href === null ? null : source.link(href);
    if (link !== null) {
      to.setAttribute(LINK_ATTRIBUTE, link);
      to.setAttribute('role', 'link');
      to.setAttribute('tabindex', '0');
    }
  }
}

/** Deeper than any real book; more would only be there to crash the browser. */
const MAX_DEPTH = 400;

/** Copies what is allowed of `from` into `to`, which belongs to the frame. */
function copyChildren(from: Node, to: Node, source: ChapterSource, depth: number): void {
  if (depth > MAX_DEPTH) return;
  const page = to.ownerDocument!;
  for (const node of from.childNodes) {
    if (node.nodeType === Node.TEXT_NODE || node.nodeType === Node.CDATA_SECTION_NODE) {
      to.appendChild(page.createTextNode(node.nodeValue ?? ''));
      continue;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) continue;
    const element = node as Element;
    const { localName, namespaceURI } = element;
    if (DROPPED.has(localName) && !(namespaceURI === SVG && localName === 'title')) continue;
    if (!ELEMENTS[namespaceURI ?? '']?.has(localName)) {
      copyChildren(element, to, source, depth + 1);
      continue;
    }
    const copy = page.createElementNS(namespaceURI, localName);
    copyAttributes(element, copy, source);
    // Nothing in the frame can open it.
    if (localName === 'details') copy.setAttribute('open', '');
    to.appendChild(copy);
    copyChildren(element, copy, source, depth + 1);
  }
}

/** Fills `target`, in the frame, with a chapter. What was there before goes. */
export function showChapter(chapter: Document, target: HTMLElement, source: ChapterSource): void {
  target.replaceChildren();
  target.removeAttribute('id');
  const root = chapter.documentElement;
  const body = [...root.children].find(({ localName }) => localName === 'body');
  const page = target.ownerDocument;
  page.documentElement.lang =
    body?.getAttribute('lang') ??
    root.getAttribute('lang') ??
    root.getAttributeNS('http://www.w3.org/XML/1998/namespace', 'lang') ??
    '';
  page.body.className = body?.getAttribute('class') ?? '';
  // A drawing can be a chapter of its own.
  if (body === undefined) {
    const holder = chapter.createDocumentFragment();
    holder.append(root.cloneNode(true));
    copyChildren(holder, target, source, 0);
  } else {
    copyChildren(body, target, source, 0);
    // Contents often link to the start of a chapter by the id of its body.
    if (body.id !== '') target.id = body.id;
  }
}

/** "rtl" as an attribute, or as many books have it, only in their styles. */
export function isRightToLeft(chapter: Document, css: string): boolean {
  const root = chapter.documentElement;
  const body = [...root.children].find(({ localName }) => localName === 'body');
  const dir = body?.getAttribute('dir') ?? root.getAttribute('dir');
  if (dir != null) return dir.toLowerCase() === 'rtl';
  return /(?:^|[\s,}])(?:html|body)\s*\{[^}]*direction\s*:\s*rtl/i.test(css);
}

/** The styles of a chapter: its files, and those written into it. */
export function chapterStyles(
  chapter: Document,
  readStyles: (href: string) => string | null,
): string {
  const head = [...chapter.documentElement.children].find(({ localName }) => localName === 'head');
  const parts = [...(head?.children ?? [])].flatMap((element) => {
    if (element.localName === 'style') return [element.textContent ?? ''];
    if (element.localName !== 'link') return [];
    const isStyles = /(?:^|\s)stylesheet(?:\s|$)/i.test(element.getAttribute('rel') ?? '');
    const css = isStyles ? readStyles(element.getAttribute('href') ?? '') : null;
    return css === null ? [] : [css];
  });
  return makeSizesRelative(parts.join('\n'));
}
