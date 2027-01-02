import { lookup } from 'node:dns/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_PICTURE_BYTES } from '../artwork/pictures.js';
import { fetchCoverUrl } from './url.js';

/**
 * The cover address fetch (M24, issue #410): an admin's address is untrusted
 * like any upload — never an internal one, on the first request or on a
 * redirect, and the answer stays within the picture's bounds.
 */

vi.mock('node:dns/promises', () => ({ lookup: vi.fn() }));

const resolved = vi.mocked(lookup);
const fetched = vi.fn();
const PUBLIC = 'https://cdn.example.com/cover.jpg';

/** Makes every name resolve to one address, as the check of #410 sees it. */
const toAddress = (address: string) =>
  resolved.mockImplementation(async () => [{ address, family: address.includes(':') ? 6 : 4 }] as never);

beforeEach(() => {
  resolved.mockReset();
  toAddress('93.184.216.34');
  fetched.mockReset();
  vi.stubGlobal('fetch', fetched);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const image = () => new Response('picture-bytes');
const to = (location: string) => new Response(null, { status: 302, headers: { location } });

describe('the cover address fetch (#410)', () => {
  it('takes the bytes at a public address, within its bounds', async () => {
    fetched.mockResolvedValue(image());
    expect(Buffer.from(await fetchCoverUrl(PUBLIC)).toString()).toBe('picture-bytes');
    expect(fetched).toHaveBeenCalledTimes(1);
    const [url, init] = fetched.mock.calls[0] as unknown as [URL, RequestInit];
    expect(String(url)).toBe(PUBLIC);
    expect(init.redirect).toBe('manual');
    expect(init.headers).toMatchObject({ accept: 'image/*' });
    expect(String((init.headers as Record<string, string>)['user-agent'])).toContain('Mediarr');
  });

  it.each([
    'file:///etc/passwd',
    'ftp://cdn.example.com/cover.jpg',
    'https://user:pass@cdn.example.com/cover.jpg',
    'not a url',
  ])('blocks %s before it is resolved', async (address) => {
    await expect(fetchCoverUrl(address)).rejects.toMatchObject({ reason: 'blocked' });
    expect(resolved).not.toHaveBeenCalled();
    expect(fetched).not.toHaveBeenCalled();
  });

  it.each([
    '0.0.0.8',
    '10.1.2.3',
    '100.64.0.1',
    '100.127.255.255',
    '127.0.0.1',
    '169.254.10.10',
    '172.16.0.9',
    '172.31.255.9',
    '192.0.0.1',
    '192.0.2.1',
    '192.168.0.1',
    '198.18.0.1',
    '198.51.100.1',
    '203.0.113.1',
    '224.0.0.1',
    '240.0.0.1',
  ])('blocks the internal v4 address %s', async (address) => {
    toAddress(address);
    await expect(fetchCoverUrl(PUBLIC)).rejects.toMatchObject({ reason: 'blocked' });
    expect(fetched).not.toHaveBeenCalled();
  });

  it.each([
    '::',
    '::1',
    '::ffff:10.0.0.1',
    '::ffff:127.0.0.1',
    '64:ff9b::a9fe:a9fe',
    '100::1',
    '2001:db8::1',
    '2002:7f00:0001::',
    '2002:c0a8:0101::',
    'fc00::1',
    'fd12:3456::1',
    'fe80::1',
    'ff02::1',
  ])('blocks the internal v6 address %s', async (address) => {
    toAddress(address);
    await expect(fetchCoverUrl(PUBLIC)).rejects.toMatchObject({ reason: 'blocked' });
    expect(fetched).not.toHaveBeenCalled();
  });

  it.each(['100.63.0.1', '172.15.0.1', '172.32.0.1', '93.184.216.34'])(
    'does not block the public v4 address %s',
    async (address) => {
      toAddress(address);
      fetched.mockResolvedValue(image());
      expect(await fetchCoverUrl(PUBLIC)).not.toBeNull();
      expect(fetched).toHaveBeenCalledTimes(1);
    },
  );

  it('does not block a public v6 address', async () => {
    toAddress('2001:4860:4860::8888');
    fetched.mockResolvedValue(image());
    expect(await fetchCoverUrl(PUBLIC)).not.toBeNull();
  });

  it('blocks a name that resolves to more than one address when one is internal', async () => {
    resolved.mockImplementation(
      async () =>
        [
          { address: '93.184.216.34', family: 4 },
          { address: '10.0.0.1', family: 4 },
        ] as never,
    );
    await expect(fetchCoverUrl(PUBLIC)).rejects.toMatchObject({ reason: 'blocked' });
    expect(fetched).not.toHaveBeenCalled();
  });

  it('blocks a literal internal address, brackets included for v6', async () => {
    toAddress('127.0.0.1');
    await expect(fetchCoverUrl('http://127.0.0.1/cover.jpg')).rejects.toMatchObject({
      reason: 'blocked',
    });
    toAddress('::1');
    await expect(fetchCoverUrl('http://[::1]/cover.jpg')).rejects.toMatchObject({
      reason: 'blocked',
    });
    expect(fetched).not.toHaveBeenCalled();
  });

  it('answers unreachable when the name resolves to nothing', async () => {
    resolved.mockRejectedValue(Object.assign(new Error('ENOTFOUND'), { code: 'ENOTFOUND' }));
    await expect(fetchCoverUrl(PUBLIC)).rejects.toMatchObject({ reason: 'unreachable' });
    resolved.mockReset();
    resolved.mockResolvedValue([] as never);
    await expect(fetchCoverUrl(PUBLIC)).rejects.toMatchObject({ reason: 'unreachable' });
    expect(fetched).not.toHaveBeenCalled();
  });

  it('answers unreachable when the fetch itself fails', async () => {
    fetched.mockRejectedValue(new TypeError('fetch failed'));
    await expect(fetchCoverUrl(PUBLIC)).rejects.toMatchObject({ reason: 'unreachable' });
  });

  it('follows a redirect, and checks the address it leads to', async () => {
    fetched
      .mockResolvedValueOnce(to('https://other.example.com/moved.jpg'))
      .mockResolvedValueOnce(image());
    expect(Buffer.from((await fetchCoverUrl(PUBLIC))!).toString()).toBe('picture-bytes');
    expect(fetched).toHaveBeenCalledTimes(2);
    expect(String(fetched.mock.calls[1]![0])).toBe('https://other.example.com/moved.jpg');
  });

  it('resolves a relative redirect against the address it came from', async () => {
    fetched.mockResolvedValueOnce(to('/moved.jpg')).mockResolvedValueOnce(image());
    expect(await fetchCoverUrl(PUBLIC)).not.toBeNull();
    expect(String(fetched.mock.calls[1]![0])).toBe('https://cdn.example.com/moved.jpg');
  });

  it('blocks a redirect to an internal address, after one fetch', async () => {
    // The first hop public, the redirect's own name internal.
    toAddress('127.0.0.1');
    resolved.mockResolvedValueOnce([{ address: '93.184.216.34', family: 4 }] as never);
    fetched.mockResolvedValueOnce(to('http://127.0.0.1/cover.jpg'));
    await expect(fetchCoverUrl(PUBLIC)).rejects.toMatchObject({ reason: 'blocked' });
    expect(fetched).toHaveBeenCalledTimes(1);
  });

  it('gives up on a chain that keeps redirecting', async () => {
    fetched.mockImplementation(async () => to('https://cdn.example.com/next.jpg'));
    await expect(fetchCoverUrl(PUBLIC)).rejects.toMatchObject({ reason: 'too_many_redirects' });
    expect(fetched).toHaveBeenCalledTimes(6);
  });

  it('answers bad_answer to an error, and to a redirect with nowhere to go', async () => {
    fetched.mockResolvedValue(new Response('busy', { status: 503 }));
    await expect(fetchCoverUrl(PUBLIC)).rejects.toMatchObject({ reason: 'bad_answer' });
    fetched.mockReset();
    fetched.mockResolvedValue(new Response(null, { status: 302 }));
    await expect(fetchCoverUrl(PUBLIC)).rejects.toMatchObject({ reason: 'bad_answer' });
  });

  it('stops reading an answer that is too large', async () => {
    let sent = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += 1024 * 1024;
        controller.enqueue(new Uint8Array(1024 * 1024));
      },
    });
    fetched.mockResolvedValue(new Response(endless));
    await expect(fetchCoverUrl(PUBLIC)).rejects.toMatchObject({ reason: 'too_large' });
    expect(sent).toBeLessThan(MAX_PICTURE_BYTES + 3 * 1024 * 1024);
  });

  it("hands the caller's own abort back, rather than a cover failure", async () => {
    const controller = new AbortController();
    controller.abort();
    const { signal } = controller;
    fetched.mockImplementation(async (_url, init) => {
      (init?.signal as AbortSignal).throwIfAborted();
      return image();
    });
    await expect(fetchCoverUrl(PUBLIC, signal)).rejects.toMatchObject({ name: 'AbortError' });
  });
});