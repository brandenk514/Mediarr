import { describe, expect, it, vi } from 'vitest';
import { AudiobookMetadataError } from '@mediarr/module-audiobooks';
import { BooksMetadataError } from '@mediarr/module-books';
import { MAX_PICTURE_BYTES } from './pictures.js';
import { createCoverProvider, isSameTitle, type CoverRequest } from './provider.js';

const GROUP = '1b022e01-4da6-387b-8658-8678046e4cef';
const RELEASE = '2b022e01-4da6-387b-8658-8678046e4cef';
const album: CoverRequest = {
  from: 'coverartarchive',
  releaseGroupId: GROUP,
  releaseMbid: RELEASE,
};
/** An audiobook's cover request (#410): the ASIN the store answers for. */
const audiobook: CoverRequest = { from: 'audnexus', asin: 'B08G9PH11Z' };
const { signal } = new AbortController();
const picture = () => new Response('picture');
const to = (location: string) => new Response(null, { status: 307, headers: { location } });
const none = () => new Response(null, { status: 404 });

function provider(
  answers: (() => Response)[],
  getWork = vi.fn(async () => null as never),
  getBook = vi.fn(async () => ({ coverImageUrl: null }) as never),
) {
  const asked: string[] = [];
  const rests: number[] = [];
  const { cover } = createCoverProvider({
    books: { getWork },
    audiobooks: { getBook },
    metadataRegion: async () => 'us',
    fetchImpl: async (url, init) => {
      expect(init?.redirect).toBe('manual');
      asked.push(String(url));
      const answer = answers.shift();
      if (answer === undefined) throw new TypeError('fetch failed');
      return answer();
    },
    rest: async (ms) => void rests.push(ms),
  });
  return {
    cover: (request: CoverRequest) => cover(request, signal),
    asked,
    rests,
  };
}

describe('the providers of covers (#644)', () => {
  it('follows the Cover Art Archive to the Internet Archive, always with TLS', async () => {
    const { cover, asked } = provider([
      () => to('http://archive.org/download/x.jpg'),
      () => to('https://ia800.us.archive.org/x.jpg'),
      picture,
    ]);
    expect(Buffer.from((await cover(album))!).toString()).toBe('picture');
    expect(asked).toEqual([
      `https://coverartarchive.org/release-group/${GROUP}/front-1200`,
      'https://archive.org/download/x.jpg',
      'https://ia800.us.archive.org/x.jpg',
    ]);
  });

  it.each([
    'http://127.0.0.1/x.jpg',
    'https://archive.org.example.com/x.jpg',
    'https://archive.org:8443/x.jpg',
    'file:///etc/passwd',
  ])('does not follow it to %s', async (location) => {
    const { cover, asked } = provider([() => to(location), picture]);
    await expect(cover(album)).rejects.toMatchObject({ code: 'bad_answer' });
    expect(asked).toHaveLength(1);
  });

  it('asks for the release when the group has no cover, and rests before each', async () => {
    const { cover, asked, rests } = provider([none, none]);
    expect(await cover(album)).toBeNull();
    expect(asked[1]).toBe(`https://coverartarchive.org/release/${RELEASE}/front-1200`);
    expect(rests).toEqual([1000, 1000]);
  });

  it('takes a smaller copy or the original when the large copy is missing', async () => {
    const moved = () => to('https://archive.org/download/x.jpg');
    const { cover, asked } = provider([moved, none, moved, none, moved, picture]);
    expect(await cover(album)).not.toBeNull();
    expect(asked.filter((url) => url.includes('coverartarchive'))).toEqual(
      ['front-1200', 'front-500', 'front'].map(
        (front) => `https://coverartarchive.org/release-group/${GROUP}/${front}`,
      ),
    );
  });

  it('tells "has no cover" from "did not answer"', async () => {
    await expect(provider([]).cover(album)).rejects.toMatchObject({
      code: 'unreachable',
    });
    await expect(
      provider([() => new Response('busy', { status: 503 })]).cover(album),
    ).rejects.toMatchObject({ code: 'bad_answer' });
    await expect(
      provider(Array.from({ length: 9 }, () => () => to('https://archive.org/'))).cover(album),
    ).rejects.toMatchObject({ code: 'too_many_redirects' });
  });

  it('stops reading a picture that is too large', async () => {
    let sent = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += 1024 * 1024;
        controller.enqueue(new Uint8Array(1024 * 1024));
      },
    });
    const { cover } = provider([() => new Response(endless), none]);
    expect(await cover(album)).toBeNull();
    expect(sent).toBeLessThan(MAX_PICTURE_BYTES + 3 * 1024 * 1024);
  });

  const book: CoverRequest = {
    from: 'openlibrary',
    workKey: 'OL45804W',
    editions: [
      { editionKey: 'OL7353617M', isbn: '9780140328721' },
      { editionKey: null, isbn: '9780140328722' },
      { editionKey: '../../x', isbn: null },
    ],
  };

  it('asks Open Library by edition, by ISBN, then for the work', async () => {
    const getWork = vi.fn(
      async () =>
        ({
          coverImageUrl: 'https://covers.openlibrary.org/b/id/5-L.jpg',
        }) as never,
    );
    const { cover, asked } = provider([none, none, picture], getWork);
    expect(await cover(book)).not.toBeNull();
    expect(asked).toEqual([
      'https://covers.openlibrary.org/b/olid/OL7353617M-L.jpg?default=false',
      'https://covers.openlibrary.org/b/isbn/9780140328722-L.jpg?default=false',
      'https://covers.openlibrary.org/b/id/5-L.jpg?default=false',
    ]);
  });

  it('counts a work that Open Library does not know as one without a cover', async () => {
    const failing = (reason: 'not_found' | 'timeout') =>
      provider(
        [none, none],
        vi.fn(async () => {
          throw new BooksMetadataError(reason);
        }),
      ).cover(book);
    expect(await failing('not_found')).toBeNull();
    await expect(failing('timeout')).rejects.toMatchObject({
      code: 'unreachable',
    });
  });
});

describe('the audiobook covers (#410)', () => {
  const coverUrl = 'https://m.media-amazon.com/images/I/81Nzlrfud+L.jpg';
  const withCover = (url: string | null) =>
    vi.fn(async () => ({ coverImageUrl: url }) as never);

  it('asks Audnexus for the cover of an ASIN, and downloads it', async () => {
    const getBook = withCover(coverUrl);
    const { cover, asked, rests } = provider([picture], undefined, getBook);
    expect(Buffer.from((await cover(audiobook))!).toString()).toBe('picture');
    // The setting's region, and the client's own pace between asks.
    expect(getBook).toHaveBeenCalledWith('B08G9PH11Z', 'us');
    expect(asked).toEqual([coverUrl]);
    expect(rests).toEqual([1000]);
  });

  it('counts a book Audnexus does not know as one without a cover', async () => {
    const getBook = vi.fn(async () => {
      throw new AudiobookMetadataError('not_found');
    });
    const { cover, asked } = provider([none], undefined, getBook);
    expect(await cover(audiobook)).toBeNull();
    expect(asked).toEqual([]);
  });

  it('tells the provider\'s other failures apart from "no cover"', async () => {
    for (const [reason, code] of [
      ['timeout', 'timeout'],
      ['unreachable', 'unreachable'],
      ['rate_limited', 'bad_answer'],
      ['upstream', 'bad_answer'],
      ['invalid_response', 'bad_answer'],
    ] as const) {
      const getBook = vi.fn(async () => {
        throw new AudiobookMetadataError(reason);
      });
      await expect(provider([], undefined, getBook).cover(audiobook)).rejects.toMatchObject({
        code,
      });
    }
  });

  it('asks nothing when the book carries no cover address', async () => {
    const { cover, asked, rests } = provider([none], undefined, withCover(null));
    expect(await cover(audiobook)).toBeNull();
    expect(asked).toEqual([]);
    expect(rests).toEqual([]);
  });

  it.each([
    'http://m.media-amazon.com/images/I/x.jpg',
    'https://m.media-amazon.com:8443/images/I/x.jpg',
    'https://m.media-amazon.com.evil.example.com/images/I/x.jpg',
  ])('does not download a cover from %s', async (address) => {
    const { cover } = provider([none], undefined, withCover(address));
    await expect(cover(audiobook)).rejects.toMatchObject({ code: 'bad_answer' });
  });

  it('counts a cover whose address moved away as no cover', async () => {
    const { cover } = provider(
      [
        () => to('https://images-na.ssl-images-amazon.com/images/S/x.jpg'),
        () => new Response(null, { status: 404 }),
      ],
      undefined,
      withCover(coverUrl),
    );
    expect(await cover(audiobook)).toBeNull();
  });
});

describe('isSameTitle (#644)', () => {
  it('goes by the release group, or else by the release', () => {
    const release = { ...album, releaseGroupId: null };
    expect(isSameTitle(release, album)).toBe(true);
    expect(isSameTitle(album, { ...album, releaseMbid: null })).toBe(true);
    expect(isSameTitle(album, { ...album, releaseGroupId: RELEASE })).toBe(false);
    expect(isSameTitle(release, { ...release, releaseMbid: GROUP })).toBe(false);
  });

  it('goes by the ASIN for an audiobook (#410)', () => {
    expect(isSameTitle(audiobook, { ...audiobook })).toBe(true);
    expect(isSameTitle(audiobook, { ...audiobook, asin: 'B08G9PH12Z' })).toBe(false);
    expect(isSameTitle(audiobook, album)).toBe(false);
  });

  it('goes by the work, or else by an edition that both have', () => {
    const edition = { editionKey: null, isbn: '9780140328721' };
    const book: CoverRequest = { from: 'openlibrary', workKey: null, editions: [edition] };
    const known = { ...book, workKey: 'OL1W' };
    expect(isSameTitle(book, known)).toBe(true);
    expect(isSameTitle(known, { ...known, editions: [] })).toBe(true);
    expect(isSameTitle(known, { ...known, workKey: 'OL2W' })).toBe(false);
    expect(isSameTitle(book, { ...known, editions: [] })).toBe(false);
    expect(isSameTitle(book, album)).toBe(false);
  });
});
