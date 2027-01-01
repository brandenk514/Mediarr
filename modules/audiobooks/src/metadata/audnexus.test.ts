import { describe, expect, it } from 'vitest';
import type { AudiobookMetadataRegion } from '@mediarr/shared';
import {
  createAudnexusClient,
  type AudnexusFetch,
  type AudnexusFetchResponse,
} from './audnexus.js';
import { AudiobookMetadataError } from './types.js';

interface FakeResponseSpec {
  status: number;
  body?: unknown;
  /** Simulate an unparseable body. */
  jsonError?: boolean;
}

function fakeFetch(specs: FakeResponseSpec[]): {
  impl: AudnexusFetch;
  urls: string[];
  inits: Array<{ headers?: Record<string, string> } | undefined>;
} {
  const urls: string[] = [];
  const inits: Array<{ headers?: Record<string, string> } | undefined> = [];
  let call = 0;
  const impl: AudnexusFetch = async (url, init) => {
    urls.push(url);
    inits.push(init);
    const spec = specs[Math.min(call, specs.length - 1)] ?? { status: 200, body: {} };
    call += 1;
    return {
      status: spec.status,
      json: async () => {
        if (spec.jsonError) throw new SyntaxError('not json');
        return spec.body;
      },
    } satisfies AudnexusFetchResponse;
  };
  return { impl, urls, inits };
}

// Recorded shapes (live-verified against api.audnex.us 2027-01-01, issue
// #407): the catalog search answers with up to ten FULL book records —
// an ASIN-shaped query finds the book itself — and the book, author and
// chapter records carry the fields below. The service's own 404 for an
// ASIN the region does not carry and its 400 for a bad query are recorded
// as they came.
const BOOK_BODY = {
  asin: 'B08G9PRS1K',
  title: 'Project Hail Mary',
  subtitle: undefined,
  authors: [{ asin: 'B00G0WYW92', name: 'Andy Weir' }],
  copyright: 2021,
  description:
    'When the Sun is threatened by an alien microbe, the fate of humanity rests on the shoulders of an unlikely hero.',
  formatType: 'unabridged',
  genres: [
    { asin: '18574597011', name: 'Mystery, Thriller & Suspense', type: 'genre' },
    { asin: '18580606011', name: 'Science Fiction & Fantasy', type: 'genre' },
    { asin: '18580628011', name: 'Science Fiction', type: 'tag' },
  ],
  image: 'https://m.media-amazon.com/images/I/81Nzlrfud+L.jpg',
  isAdult: false,
  isbn: '9781603935470',
  language: 'english',
  literatureType: 'fiction',
  narrators: [{ name: 'Ray Porter' }],
  publisherName: 'Audible Studios',
  region: 'us',
  releaseDate: '2021-05-04T00:00:00.000Z',
  runtimeLengthMin: 970,
  summary:
    '<p><b>THE #1 NEW YORK TIMES BESTSELLER</b></p> <p>A lone astronaut must save the earth from disaster in this incredible new science-based thriller &mdash; now a major motion picture.</p>',
};

// The series shapes as the service carries them (live-verified: a series
// record is { asin, name, position }, position text); the positions are
// the ones the issue names, and "1-3" is a compilation's position.
const SERIES_BOOK_BODY = {
  ...BOOK_BODY,
  asin: 'B073H9PF2D',
  title: 'Leviathan Wakes',
  seriesPrimary: { asin: 'B008Y45GCQ', name: 'The Expanse', position: 'Book 1' },
  seriesSecondary: { name: 'The In Between', position: '2, Dramatized Adaptation' },
};

const RANGE_SERIES_BOOK_BODY = {
  ...BOOK_BODY,
  seriesPrimary: { name: 'A Compilation Series', position: '1-3' },
};

// An Audible blurb carrying the entity codes #407 names ("é, ©, ™ and the
// like") — the codes the sanitizer's table now decodes.
const ENTITY_BOOK_BODY = {
  ...BOOK_BODY,
  summary: '<p>Caf&eacute; &copy; 2021 &trade; and S&ouml;ren &mdash; r&eacute;told</p>',
};

const AUTHOR_BODY = {
  asin: 'B00G0WYW92',
  description:
    'ANDY WEIR built a two-decade career as a software engineer &mdash; he lives in California.',
  genres: [{ asin: '18580606011', name: 'Science Fiction & Fantasy', type: 'genre' }],
  image:
    'https://images-na.ssl-images-amazon.com/images/S/amzn-author-media-prod/dcqug62o4s52ubd61ogont4t3l.jpg',
  name: 'Andy Weir',
  region: 'us',
  similar: [{ asin: 'B001H6U8X0', name: 'Blake Crouch' }],
};

// The author search repeats an author under several of its matches —
// recorded 2027-01-01: one ASIN answered nine times under one query.
const AUTHOR_SEARCH_BODY = [
  { asin: 'B00G0WYW92', name: 'Andy Weir' },
  { asin: 'B00G0WYW92', name: 'Andy Weir' },
  { asin: 'B0BN2QN311', name: 'Andy Robinson' },
  { asin: 'B001HOS14K', name: 'Andy Ihnatko' },
];

const CHAPTERS_BODY = {
  asin: 'B08G9PRS1K',
  brandIntroDurationMs: 0,
  brandOutroDurationMs: 0,
  chapters: [
    { lengthMs: 11264, startOffsetMs: 0, startOffsetSec: 0, title: 'Opening Credits' },
    { lengthMs: 5909, startOffsetMs: 11264, startOffsetSec: 11, title: 'Dedication' },
    { lengthMs: 2203838, startOffsetMs: 17173, startOffsetSec: 17, title: 'Chapter 1' },
  ],
  isAccurate: true,
  region: 'us',
  runtimeLengthMs: 58260000,
  runtimeLengthSec: 58260,
};

// The service's own error bodies, as recorded 2027-01-01.
const NOT_FOUND_BODY = {
  error: {
    code: 'REGION_UNAVAILABLE',
    message: "Item not available in region 'us' for ASIN: B000000000",
    details: { asin: 'B000000000', code: 'REGION_UNAVAILABLE' },
  },
};
const BAD_REQUEST_BODY = { error: 'Bad Request', message: 'q is required' };

function client(overrides: Partial<Parameters<typeof createAudnexusClient>[0]> = {}) {
  return createAudnexusClient({
    now: () => 1_000,
    sleep: async () => undefined,
    minRequestIntervalMs: 0,
    ...overrides,
  });
}

async function expectReason(promise: Promise<unknown>, reason: string): Promise<void> {
  await expect(promise).rejects.toSatisfy(
    (error: unknown) => error instanceof AudiobookMetadataError && error.reason === reason,
  );
}

describe('createAudnexusClient — searching', () => {
  it('searches the catalog and maps the hits, dropping records it cannot name', async () => {
    const searchBody = [
      // A repeated author name in the hit: authorNames dedupes it.
      { ...BOOK_BODY, authors: [{ asin: 'B00G0WYW92', name: 'Andy Weir' }, { name: 'Andy Weir' }] },
      // A record without a title is not a book this client can name.
      { asin: 'B0NAMELESS', authors: [{ name: 'Somebody' }] },
    ];
    const { impl, urls } = fakeFetch([{ status: 200, body: searchBody }]);
    const hits = await client({ fetchImpl: impl }).searchBooks('project hail mary', 'us');

    expect(urls[0]).toContain('api.audnex.us/books/search');
    expect(urls[0]).toContain('q=project+hail+mary');
    expect(urls[0]).toContain('region=us');
    expect(hits).toEqual([
      {
        asin: 'B08G9PRS1K',
        title: 'Project Hail Mary',
        authorNames: ['Andy Weir'],
        coverImageUrl: 'https://m.media-amazon.com/images/I/81Nzlrfud+L.jpg',
        runtimeMinutes: 970,
        releaseDate: '2021-05-04T00:00:00.000Z',
      },
    ]);
  });

  it('sends an ASIN-shaped query as it is — the search finds the book itself', async () => {
    const { impl, urls } = fakeFetch([{ status: 200, body: [BOOK_BODY] }]);
    const hits = await client({ fetchImpl: impl }).searchBooks('B08G9PRS1K', 'us');

    expect(urls[0]).toContain('q=B08G9PRS1K');
    expect(hits).toHaveLength(1);
    expect(hits[0]?.asin).toBe('B08G9PRS1K');
  });

  it('answers an empty list when the catalog matches nothing', async () => {
    const { impl } = fakeFetch([{ status: 200, body: [] }]);
    await expect(client({ fetchImpl: impl }).searchBooks('nothing here', 'us')).resolves.toEqual(
      [],
    );
  });

  it('sends the accept and user-agent headers', async () => {
    const { impl, inits } = fakeFetch([{ status: 200, body: [] }]);
    await client({ fetchImpl: impl }).searchAuthors('andy weir');

    expect(inits[0]?.headers?.accept).toBe('application/json');
    expect(inits[0]?.headers?.['user-agent']).toContain('Mediarr');
  });
});

describe('createAudnexusClient — books', () => {
  it('maps a book to its metadata, sanitizing the blurb and splitting genres', async () => {
    const { impl, urls } = fakeFetch([{ status: 200, body: BOOK_BODY }]);
    const book = await client({ fetchImpl: impl }).getBook('B08G9PRS1K', 'us');

    expect(urls[0]).toContain('api.audnex.us/books/B08G9PRS1K');
    expect(urls[0]).toContain('region=us');
    expect(book).toEqual({
      asin: 'B08G9PRS1K',
      title: 'Project Hail Mary',
      subtitle: null,
      // The blurb's blocks keep the line breaks their elements end in
      // (#408 review), the way the sanitizer leaves them.
      description:
        'THE #1 NEW YORK TIMES BESTSELLER\nA lone astronaut must save the earth from disaster in this incredible new science-based thriller — now a major motion picture.',
      authors: [{ asin: 'B00G0WYW92', name: 'Andy Weir' }],
      narrators: [{ asin: null, name: 'Ray Porter' }],
      publisher: 'Audible Studios',
      releaseDate: '2021-05-04T00:00:00.000Z',
      language: 'english',
      isbn: '9781603935470',
      genres: ['Mystery, Thriller & Suspense', 'Science Fiction & Fantasy'],
      tags: ['Science Fiction'],
      abridged: false,
      explicit: false,
      runtimeMinutes: 970,
      series: [],
      coverImageUrl: 'https://m.media-amazon.com/images/I/81Nzlrfud+L.jpg',
    });
  });

  it('cleans series positions to plain numbers, primary first', async () => {
    const { impl } = fakeFetch([{ status: 200, body: SERIES_BOOK_BODY }]);
    const book = await client({ fetchImpl: impl }).getBook('B073H9PF2D', 'us');

    expect(book.series).toEqual([
      { name: 'The Expanse', sequence: 1 },
      { name: 'The In Between', sequence: 2 },
    ]);
  });

  it('leaves a position that is not one number null', async () => {
    const { impl } = fakeFetch([{ status: 200, body: RANGE_SERIES_BOOK_BODY }]);
    const book = await client({ fetchImpl: impl }).getBook('B08G9PRS1K', 'us');

    expect(book.series).toEqual([{ name: 'A Compilation Series', sequence: null }]);
  });

  it('decodes the entity codes the issue names in a blurb', async () => {
    const { impl } = fakeFetch([{ status: 200, body: ENTITY_BOOK_BODY }]);
    const book = await client({ fetchImpl: impl }).getBook('B08G9PRS1K', 'us');

    expect(book.description).toBe('Café © 2021 ™ and Sören — rétold');
  });

  it('falls back to the short description and answers null for neither', async () => {
    const shortBody = { ...BOOK_BODY, summary: '', description: '  A short blurb.  ' };
    const shortClient = client({
      fetchImpl: fakeFetch([{ status: 200, body: shortBody }]).impl,
    });
    const short = await shortClient.getBook('B08G9PRS1K', 'us');
    expect(short.description).toBe('A short blurb.');

    const bareBody = { ...BOOK_BODY, summary: '', description: '  ' };
    const bare = await client({
      fetchImpl: fakeFetch([{ status: 200, body: bareBody }]).impl,
    }).getBook('B08G9PRS1K', 'us');
    expect(bare.description).toBeNull();
  });

  it('reads abridged from the format type, and null from anything else', async () => {
    const abridged = await client({
      fetchImpl: fakeFetch([{ status: 200, body: { ...BOOK_BODY, formatType: 'abridged' } }]).impl,
    }).getBook('B08G9PRS1K', 'us');
    expect(abridged.abridged).toBe(true);

    const neither = await client({
      fetchImpl: fakeFetch([{ status: 200, body: { ...BOOK_BODY, formatType: 'podcast' } }]).impl,
    }).getBook('B08G9PRS1K', 'us');
    expect(neither.abridged).toBeNull();
  });

  it('uppercases a lower-case ASIN before it reaches the URL', async () => {
    const { impl, urls } = fakeFetch([{ status: 200, body: BOOK_BODY }]);
    await client({ fetchImpl: impl }).getBook('b08g9prs1k', 'us');

    expect(urls[0]).toContain('/books/B08G9PRS1K');
  });

  it('rejects a malformed ASIN, region, query or author name before any request', async () => {
    const { impl, urls } = fakeFetch([]);
    const provider = client({ fetchImpl: impl });

    await expect(provider.getBook('B08G9PRS', 'us')).rejects.toThrow(TypeError);
    await expect(provider.getBook('B08G9PRS1KX', 'us')).rejects.toThrow(TypeError);
    await expect(provider.getBook('B08G9PRS1-', 'us')).rejects.toThrow(TypeError);
    // The region is typed; the cast stands in for a caller that did not
    // respect the type — the guard refuses it before any request leaves.
    await expect(
      provider.getBook('B08G9PRS1K', 'zz' as unknown as AudiobookMetadataRegion),
    ).rejects.toThrow(TypeError);
    await expect(provider.searchBooks('   ', 'us')).rejects.toThrow(TypeError);
    await expect(provider.searchBooks('x'.repeat(101), 'us')).rejects.toThrow(TypeError);
    await expect(provider.searchAuthors('a')).rejects.toThrow(TypeError);
    expect(urls).toHaveLength(0);
  });
});

describe('createAudnexusClient — authors', () => {
  it('dedupes the author search by ASIN, keeping the first spelling', async () => {
    const { impl, urls } = fakeFetch([{ status: 200, body: AUTHOR_SEARCH_BODY }]);
    const hits = await client({ fetchImpl: impl }).searchAuthors('andy weir');

    expect(urls[0]).toContain('api.audnex.us/authors');
    expect(urls[0]).toContain('name=andy+weir');
    expect(urls[0]).not.toContain('region');
    expect(hits).toEqual([
      { asin: 'B00G0WYW92', name: 'Andy Weir' },
      { asin: 'B0BN2QN311', name: 'Andy Robinson' },
      { asin: 'B001HOS14K', name: 'Andy Ihnatko' },
    ]);
  });

  it('maps an author to the biography and the image, sanitizing both ways', async () => {
    const { impl, urls } = fakeFetch([{ status: 200, body: AUTHOR_BODY }]);
    const author = await client({ fetchImpl: impl }).getAuthor('B00G0WYW92', 'us');

    expect(urls[0]).toContain('api.audnex.us/authors/B00G0WYW92');
    expect(urls[0]).toContain('region=us');
    expect(author).toEqual({
      asin: 'B00G0WYW92',
      name: 'Andy Weir',
      biography:
        'ANDY WEIR built a two-decade career as a software engineer — he lives in California.',
      imageUrl:
        'https://images-na.ssl-images-amazon.com/images/S/amzn-author-media-prod/dcqug62o4s52ubd61ogont4t3l.jpg',
    });
  });

  it('answers a null biography for an author the source says nothing about', async () => {
    const { impl } = fakeFetch([{ status: 200, body: { asin: 'B00G0WYW92', name: 'Andy Weir' } }]);
    const author = await client({ fetchImpl: impl }).getAuthor('B00G0WYW92', 'us');

    expect(author.biography).toBeNull();
    expect(author.imageUrl).toBeNull();
  });
});

describe('createAudnexusClient — chapters', () => {
  it('maps the chapters to start and end times', async () => {
    const { impl, urls } = fakeFetch([{ status: 200, body: CHAPTERS_BODY }]);
    const chapters = await client({ fetchImpl: impl }).getChapters('B08G9PRS1K', 'us');

    expect(urls[0]).toContain('api.audnex.us/books/B08G9PRS1K/chapters');
    expect(chapters).toEqual([
      { startMs: 0, endMs: 11264, title: 'Opening Credits' },
      { startMs: 11264, endMs: 17173, title: 'Dedication' },
      { startMs: 17173, endMs: 2221011, title: 'Chapter 1' },
    ]);
  });

  it('drops a chapter without a usable start and leaves the end null without a length', async () => {
    const body = {
      chapters: [
        { lengthMs: 1000, startOffsetMs: 0, title: 'Chapter 1' },
        { lengthMs: 1000 },
        { lengthMs: null, startOffsetMs: 500, title: 'Chapter 2' },
        { lengthMs: 1000, startOffsetMs: -1, title: 'Bad' },
      ],
    };
    const chapters = await client({ fetchImpl: fakeFetch([{ status: 200, body }]).impl }).getChapters(
      'B08G9PRS1K',
      'us',
    );

    expect(chapters).toEqual([
      { startMs: 0, endMs: 1000, title: 'Chapter 1' },
      { startMs: 500, endMs: null, title: 'Chapter 2' },
    ]);
  });

  it('answers an empty list for a book that carries no chapters', async () => {
    const { impl } = fakeFetch([{ status: 200, body: { chapters: [] } }]);
    await expect(client({ fetchImpl: impl }).getChapters('B08G9PRS1K', 'us')).resolves.toEqual([]);
  });
});

describe('createAudnexusClient — failures map to static reason codes', () => {
  it('maps the service 404s — unknown, region-unavailable, delisted — to not_found', async () => {
    const { impl } = fakeFetch([{ status: 404, body: NOT_FOUND_BODY }]);
    await expectReason(client({ fetchImpl: impl }).getBook('B000000000', 'us'), 'not_found');
  });

  it('maps 429 to rate_limited and 5xx to upstream', async () => {
    const limited = client({ fetchImpl: fakeFetch([{ status: 429, body: {} }]).impl });
    await expectReason(limited.getBook('B08G9PRS1K', 'us'), 'rate_limited');

    const upstream = client({ fetchImpl: fakeFetch([{ status: 500, body: {} }]).impl });
    await expectReason(upstream.getBook('B08G9PRS1K', 'us'), 'upstream');
  });

  it('maps a 400 — the service refusing the query — to upstream', async () => {
    const { impl } = fakeFetch([{ status: 400, body: BAD_REQUEST_BODY }]);
    await expectReason(client({ fetchImpl: impl }).searchBooks('x', 'us'), 'upstream');
  });

  it('maps timeouts and unreachable hosts to their static reasons', async () => {
    const timeout = new Error('The operation was aborted due to timeout');
    timeout.name = 'TimeoutError';
    const timedOut = client({
      fetchImpl: async () => {
        throw timeout;
      },
    });
    await expectReason(timedOut.getBook('B08G9PRS1K', 'us'), 'timeout');

    const unreachable = client({
      fetchImpl: async () => {
        throw new Error('getaddrinfo ENOTFOUND');
      },
    });
    await expectReason(unreachable.getBook('B08G9PRS1K', 'us'), 'unreachable');
  });

  it('maps unparseable, erroring and malformed bodies to invalid_response', async () => {
    const unparseable = client({ fetchImpl: fakeFetch([{ status: 200, jsonError: true }]).impl });
    await expectReason(unparseable.getBook('B08G9PRS1K', 'us'), 'invalid_response');

    const errored = client({ fetchImpl: fakeFetch([{ status: 200, body: BAD_REQUEST_BODY }]).impl });
    await expectReason(errored.getBook('B08G9PRS1K', 'us'), 'invalid_response');

    const malformed = client({ fetchImpl: fakeFetch([{ status: 200, body: { asin: 'B08G9PRS1K' } }]).impl });
    await expectReason(malformed.getBook('B08G9PRS1K', 'us'), 'invalid_response');
  });

  it('does not cache failures', async () => {
    const { impl, urls } = fakeFetch([{ status: 404, body: NOT_FOUND_BODY }]);
    const provider = client({ fetchImpl: impl });
    await expectReason(provider.getBook('B000000000', 'us'), 'not_found');
    await expectReason(provider.getBook('B000000000', 'us'), 'not_found');
    expect(urls).toHaveLength(2);
  });
});

describe('createAudnexusClient — throttle, cache and shared lookups', () => {
  it('throttles requests to the minimum interval', async () => {
    let currentTime = 0;
    const slept: number[] = [];
    const { impl } = fakeFetch([
      { status: 200, body: BOOK_BODY },
      { status: 200, body: AUTHOR_BODY },
    ]);
    const provider = client({
      fetchImpl: impl,
      now: () => currentTime,
      sleep: async (ms) => {
        slept.push(ms);
        currentTime += ms;
      },
      minRequestIntervalMs: 1_000,
    });

    await provider.getBook('B08G9PRS1K', 'us');
    expect(slept).toHaveLength(0); // The first request is never throttled.
    await provider.getAuthor('B00G0WYW92', 'us');
    expect(slept).toEqual([1_000]);
  });

  it('spaces parallel requests by the minimum interval (#299)', async () => {
    let currentTime = 0;
    const slept: number[] = [];
    const starts: number[] = [];
    const provider = client({
      fetchImpl: async () => {
        starts.push(currentTime);
        return {
          status: 200,
          json: async () => BOOK_BODY,
        } satisfies AudnexusFetchResponse;
      },
      now: () => currentTime,
      sleep: async (ms) => {
        slept.push(ms);
        // Yield a macrotask (like real setTimeout) so the preceding fetch starts
        // before the fake clock advances.
        await new Promise<void>((resolve) => {
          setTimeout(resolve, 0);
        });
        currentTime += ms;
      },
      minRequestIntervalMs: 1_000,
    });

    await Promise.all([
      provider.getBook('B08G9PRS1K', 'us'),
      provider.getBook('B073H9PF2D', 'us'),
      provider.getBook('B0FTT6KFKR', 'us'),
    ]);

    expect(slept).toEqual([1_000, 1_000]);
    expect(starts).toEqual([0, 1_000, 2_000]);
  });

  it('shares one upstream request between identical parallel lookups', async () => {
    const { impl, urls } = fakeFetch([{ status: 200, body: BOOK_BODY }]);
    const slept: number[] = [];
    const provider = client({
      fetchImpl: impl,
      minRequestIntervalMs: 1_000,
      sleep: async (ms) => {
        slept.push(ms);
      },
    });

    const results = await Promise.all(
      Array.from({ length: 10 }, () => provider.getBook('B08G9PRS1K', 'us')),
    );

    expect(urls).toHaveLength(1);
    expect(slept).toHaveLength(0);
    for (const result of results) expect(result).toEqual(results[0]);
  });

  it('shares a failure with parallel callers but retries it afterwards', async () => {
    const { impl, urls } = fakeFetch([
      { status: 500, body: {} },
      { status: 200, body: BOOK_BODY },
    ]);
    const provider = client({ fetchImpl: impl });

    await Promise.all([
      expectReason(provider.getBook('B08G9PRS1K', 'us'), 'upstream'),
      expectReason(provider.getBook('B08G9PRS1K', 'us'), 'upstream'),
    ]);
    expect(urls).toHaveLength(1);

    await expect(provider.getBook('B08G9PRS1K', 'us')).resolves.toBeDefined();
    expect(urls).toHaveLength(2);
  });

  it('caches an answer until its TTL passes', async () => {
    let currentTime = 0;
    const { impl, urls } = fakeFetch([{ status: 200, body: BOOK_BODY }]);
    const provider = client({
      fetchImpl: impl,
      now: () => currentTime,
      minRequestIntervalMs: 0,
      cacheTtlMs: 1_000,
    });

    await provider.getBook('B08G9PRS1K', 'us');
    currentTime = 999;
    await provider.getBook('B08G9PRS1K', 'us');
    expect(urls).toHaveLength(1);

    currentTime = 1_001;
    await provider.getBook('B08G9PRS1K', 'us');
    expect(urls).toHaveLength(2);
  });

  it('caches each region and query as its own answer', async () => {
    const { impl, urls } = fakeFetch([{ status: 200, body: [BOOK_BODY] }]);
    const provider = client({ fetchImpl: impl });

    await provider.searchBooks('project hail mary', 'us');
    await provider.searchBooks('project hail mary', 'us');
    await provider.searchBooks('project hail mary', 'uk');
    expect(urls).toHaveLength(2);
    expect(urls[0]).toContain('region=us');
    expect(urls[1]).toContain('region=uk');
  });

  it('rejects a burst beyond the queue limit instead of queueing past the timeout', async () => {
    let time = 0;
    const starts: number[] = [];
    const provider = client({
      fetchImpl: async () => {
        starts.push(time);
        return { status: 200, json: async () => BOOK_BODY } satisfies AudnexusFetchResponse;
      },
      now: () => time,
      minRequestIntervalMs: 1_000,
      sleep: async (ms) => {
        await new Promise<void>((resolve) => {
          setTimeout(resolve, 0);
        });
        time += ms;
      },
    });

    const results = await Promise.allSettled(
      Array.from({ length: 60 }, (_, index) => provider.getBook(`B${String(index).padStart(9, '0')}`, 'us')),
    );

    const rejected = results.filter((result) => result.status === 'rejected');
    expect(rejected).toHaveLength(60 - starts.length);
    expect(rejected.length).toBeGreaterThan(0);
    for (const { reason } of rejected) {
      expect(reason).toBeInstanceOf(AudiobookMetadataError);
      expect((reason as AudiobookMetadataError).reason).toBe('rate_limited');
    }
    // Every accepted request starts within the default 10 s fetch timeout.
    expect(Math.max(...starts)).toBeLessThan(10_000);

    // The queue drains, so later lookups are accepted again.
    await expect(provider.getBook('B08G9PRS1K', 'us')).resolves.toBeDefined();
  });
});