import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api';
import { pdfFile } from './pdf-file';

const BYTES = new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
const part = (begin: number, end: number) =>
  new Response(BYTES.slice(begin, end), {
    status: 206,
    headers: { 'Content-Range': `bytes ${begin}-${end - 1}/${BYTES.length}` },
  });
const request = vi.fn<(range: string, signal: AbortSignal) => Promise<Response>>();
const { signal } = new AbortController();

beforeEach(() => {
  vi.useFakeTimers();
  request.mockReset();
});
afterEach(() => vi.useRealTimers());

describe('pdfFile', () => {
  it('reads the parts that are asked for', async () => {
    request.mockResolvedValue(part(2, 5));
    const file = await pdfFile(part(0, 1), request);
    expect(file.length).toBe(10);
    expect(new Uint8Array(await file.read(2, 5, signal))).toEqual(BYTES.slice(2, 5));
    expect(request).toHaveBeenCalledExactlyOnceWith('bytes=2-4', signal);
  });

  it('asks once more after a short drop of the connection', async () => {
    request.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValue(part(2, 5));
    const reading = (await pdfFile(part(0, 1), request)).read(2, 5, signal);
    await vi.runAllTimersAsync();
    expect(new Uint8Array(await reading)).toEqual(BYTES.slice(2, 5));
    expect(request).toHaveBeenCalledTimes(2);
  });

  it.each([
    [new TypeError('Failed to fetch'), 2],
    [new ApiError(503, null), 2],
    [new ApiError(401, null), 1],
  ])('gives up after %s, having asked %i times', async (error, times) => {
    request.mockRejectedValue(error);
    const file = await pdfFile(part(0, 1), request);
    const failed = expect(file.read(2, 5, signal)).rejects.toBe(error);
    await vi.runAllTimersAsync();
    await failed;
    expect(request).toHaveBeenCalledTimes(times);
  });

  it('does not ask again once the book is closed', async () => {
    const stop = new AbortController();
    request.mockRejectedValue(new TypeError('Failed to fetch'));
    const file = await pdfFile(part(0, 1), request);
    const failed = expect(file.read(2, 5, stop.signal)).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(10);
    stop.abort();
    await vi.runAllTimersAsync();
    await failed;
    expect(request).toHaveBeenCalledOnce();
  });

  it('refuses a part of another size', async () => {
    request.mockImplementation(async () => part(0, 10));
    const file = await pdfFile(part(0, 1), request);
    const failed = expect(file.read(2, 5, signal)).rejects.toThrow('Not the part');
    await vi.runAllTimersAsync();
    await failed;
  });

  it('works when the whole file comes at once', async () => {
    const file = await pdfFile(new Response(BYTES), request);
    expect(file.length).toBe(10);
    expect(new Uint8Array(await file.read(2, 5, signal))).toEqual(BYTES.slice(2, 5));
    expect(request).not.toHaveBeenCalled();
  });
});
