import { beforeEach, describe, expect, it, vi } from 'vitest';
import { epubFixture, xhtml } from '../../test/epub';
import { openEpub } from './epub';
import {
  chapterStyles,
  FRAME_PAGE,
  FRAME_SANDBOX,
  isRightToLeft,
  LINK_ATTRIBUTE,
  makeSizesRelative,
  showChapter,
} from './epub-content';

const OUT = 'https://attacker.example';
/** Everything a book could try: to run something, to load something, to leave. */
const HOSTILE = xhtml(
  `<h1 onclick="steal()">Title</h1>
  <script>steal()</script><script src="${OUT}/a.js"></script>
  <img src="${OUT}/pixel.png" srcset="${OUT}/2x.png 2x" onerror="steal()" alt="Remote"/>
  <img src="/api/v1/auth/me" alt="Mediarr"/><img src="cover.png" alt="Cover"/>
  <a href="/api/v1/users">Mediarr</a><a href="${OUT}" target="_top" ping="${OUT}/ping">Out</a>
  <a href="javascript:steal()">Run</a><a href="two.xhtml#here">In</a>
  <iframe src="${OUT}/frame"></iframe><object data="${OUT}/object">Old</object><embed src="${OUT}/embed"/>
  <video src="${OUT}/video" poster="${OUT}/poster" autoplay=""></video><audio src="${OUT}/audio"></audio>
  <form action="/api/v1/users" method="post"><input name="x"/><button formaction="${OUT}">Send</button></form>
  <base href="${OUT}/"/><meta http-equiv="refresh" content="0;url=${OUT}"/><link rel="stylesheet" href="${OUT}/a.css"/>
  <table background="${OUT}/table"><tr><td>Cell</td></tr></table>
  <svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" onload="steal()">
    <script>steal()</script><image xlink:href="${OUT}/svg.png"/><use href="${OUT}/use.svg#a"/><use href="#own"/>
    <rect id="own" fill="url(${OUT}/fill#a)" stroke="url(#own)"/><a xlink:href="javascript:steal()"><text>Drawn</text></a>
    <foreignObject><body xmlns="http://www.w3.org/1999/xhtml"><iframe src="${OUT}/inner"></iframe></body></foreignObject>
    <set attributeName="href" to="javascript:steal()"/><style>@import "${OUT}/svg.css";</style>
  </svg>
  <math xmlns="http://www.w3.org/1998/Math/MathML" href="javascript:steal()"><mi>x</mi></math>
  <template><img src="${OUT}/template"/></template><custom-thing data-x="1">Kept</custom-thing>`,
  `<meta http-equiv="refresh" content="0;url=${OUT}"/><base href="${OUT}/"/>`,
);

/** Puts a chapter into a page of its own, as into the frame. */
function show(source: string) {
  const book = openEpub(epubFixture({ 'one.xhtml': source, 'two.xhtml': xhtml('') }));
  const page = document.implementation.createHTMLDocument();
  const target = page.createElement('div');
  page.body.append(target);
  const asked: string[] = [];
  showChapter(book.document('OEBPS/one.xhtml')!, target, {
    imageUrl(href) {
      asked.push(href);
      return href === 'cover.png' ? 'blob:cover' : null;
    },
    link: (href) => (href.startsWith('two.xhtml') ? href : null),
  });
  return { target, page, asked };
}

describe('an EPUB that attacks the page', () => {
  let target: HTMLElement;
  beforeEach(() => ({ target } = show(HOSTILE)));

  it('runs nothing: no scripts, no handlers, no scripts in links', () => {
    expect(target.querySelector('script, iframe, object, embed, form, input, button, video, audio')).toBeNull();
    expect(target.querySelector('style, link, meta, base, template, set, foreignObject')).toBeNull();
    const names = [...target.querySelectorAll('*')].flatMap((element) => element.getAttributeNames());
    expect(names.filter((name) => /^on/i.test(name))).toEqual([]);
    expect(target.innerHTML).not.toContain('steal');
    expect(target.innerHTML).not.toContain('javascript');
  });

  it('names no address outside the book, and none of Mediarr', () => {
    expect(target.innerHTML).not.toContain('attacker.example');
    expect(target.innerHTML).not.toContain('/api/');
    const addresses = [...target.querySelectorAll('*')].flatMap((element) =>
      ['href', 'src', 'srcset', 'data', 'action', 'poster', 'xlink:href'].flatMap(
        (name) => element.getAttribute(name) ?? [],
      ),
    );
    expect(addresses).toEqual(['blob:cover', '#own']);
  });

  it('keeps the text and the links within the book, which the reader follows', () => {
    for (const text of ['Title', 'Cell', 'Drawn', 'Kept', 'Out']) expect(target.textContent).toContain(text);
    const links = [...target.querySelectorAll('a')];
    expect(links.map((link) => [link.textContent, link.getAttribute(LINK_ATTRIBUTE)])).toEqual([
      ['Mediarr', null],
      ['Out', null],
      ['Run', null],
      ['In', 'two.xhtml#here'],
    ]);
    expect(links.at(-1)!.getAttribute('tabindex')).toBe('0');
  });

  it('would still be stopped by its frame, which allows neither scripts nor a server', () => {
    // Both together would give a book all that the user can do.
    expect(FRAME_SANDBOX).toBe('allow-same-origin');
    const page = new DOMParser().parseFromString(FRAME_PAGE, 'text/html');
    const policy = page.head.firstElementChild!;
    expect(policy.getAttribute('http-equiv')).toBe('Content-Security-Policy');
    expect(policy.getAttribute('content')).toBe(
      "default-src 'none'; img-src blob: data:; style-src 'unsafe-inline'",
    );
  });
});

describe('showChapter', () => {
  it('keeps the places that links and contents name', () => {
    const { target, page } = show(
      `<html xmlns="http://www.w3.org/1999/xhtml" lang="de"><body id="start" class="prose"><a name="old">x</a></body></html>`,
    );
    expect(target.id).toBe('start');
    expect(target.querySelector('#old')).not.toBeNull();
    expect(page.documentElement.lang).toBe('de');
    expect(page.body.className).toBe('prose');
  });

  it('gives up on nesting that would crash the browser', () => {
    const { target } = show(xhtml('<div>'.repeat(3000) + 'deep' + '</div>'.repeat(3000)));
    expect(target.textContent).not.toContain('deep');
  });

  it('keeps the lines and gradients of drawings', () => {
    const { target } = show(
      xhtml(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 9 9"><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"/><line x1="1" y1="2" x2="3" y2="4" stroke="black"/></svg>',
      ),
    );
    const line = target.querySelector('line')!;
    expect(['x1', 'y1', 'x2', 'y2'].map((name) => line.getAttribute(name))).toEqual(['1', '2', '3', '4']);
    expect(target.querySelector('linearGradient')!.getAttribute('y2')).toBe('1');
  });

  it('keeps the formatting of a chapter that leaves out the namespace', () => {
    const { target } = show(
      '<?xml version="1.0"?><html><head><title>x</title></head><body><h1>One</h1><p>First<a id="n"/></p><p>Second</p><img src="cover.png"/></body></html>',
    );
    expect(target.querySelectorAll('h1, p')).toHaveLength(3);
    expect(target.querySelector('img')!.getAttribute('src')).toBe('blob:cover');
    // As in XML: an empty anchor does not swallow what follows it.
    expect(target.querySelector('#n')!.textContent).toBe('');
  });

  it('takes the styles of an element, but not over those of the reader', () => {
    const { target } = show(xhtml('<p style="font-size: 12pt !important; color: red">x</p>'));
    expect(target.querySelector('p')!.getAttribute('style')).toBe('font-size: 1rem ; color: red');
  });
});

describe('the styles of a chapter', () => {
  it('come from its own files, in order', () => {
    const chapter = new DOMParser().parseFromString(
      '<html><head><link rel="stylesheet" href="a.css"><style>p { font-size: 32px }</style><link rel="stylesheet" href="https://x.example/b.css"><link rel="icon" href="a.css"></head></html>',
      'text/html',
    );
    const read = vi.fn((href: string) => (href === 'a.css' ? 'i {}' : null));
    expect(chapterStyles(chapter, read)).toBe('i {}\np { font-size: 2rem }');
    expect(read).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['font-size: 12pt', 'font-size: 1rem'],
    ['font-size:x-small;', 'font-size:0.625rem;'],
    ['FONT-SIZE: 8px', 'FONT-SIZE: 0.5rem'],
    ['font-size: 1.2em', 'font-size: 1.2em'],
    ['font-size: smaller', 'font-size: smaller'],
    ['line-height: 14pt', 'line-height: inherit'],
    ['line-height: 1.5', 'line-height: 1.5'],
  ])('%s becomes %s', (css, expected) => expect(makeSizesRelative(css)).toBe(expected));

  it.each([
    ['<html dir="rtl"><body></body></html>', '', true],
    ['<html><body dir="ltr"></body></html>', 'body { direction: rtl }', false],
    ['<html><body></body></html>', 'p { } body { margin: 0; direction: rtl }', true],
    ['<html><body></body></html>', '.quote { direction: rtl }', false],
  ])('%s with "%s" is right to left: %s', (html, css, expected) => {
    expect(isRightToLeft(new DOMParser().parseFromString(html, 'text/html'), css)).toBe(expected);
  });
});
