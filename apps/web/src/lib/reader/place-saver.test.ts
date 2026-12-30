import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api';
import { createPlaceSaver, type PlaceSaver } from './place-saver';

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  api: { reportProgress: vi.fn() },
}));

const at = (fraction: number) => ({ place: `epub:v:0:${fraction}`, fraction });
const saved = () => vi.mocked(api.reportProgress).mock.calls.map(([{ ...body }]) => body);

let saver: PlaceSaver;
beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(api.reportProgress).mockReset().mockResolvedValue({} as never);
  saver = createPlaceSaver('b1');
});
afterEach(async () => {
  await saver.close();
  vi.useRealTimers();
});

describe('createPlaceSaver', () => {
  it('saves where someone who leafs through the book ends up', async () => {
    for (const fraction of [0.1, 0.2, 0.3]) {
      saver.moved(at(fraction));
      await vi.advanceTimersByTimeAsync(500);
    }
    expect(saved()).toEqual([]);
    await vi.advanceTimersByTimeAsync(1_500);
    expect(saved()).toEqual([
      { title: { type: 'book', id: 'b1' }, ...at(0.3), recordedAt: expect.any(String) },
    ]);
  });

  it('saves at once when the page is hidden, and when the book is closed', async () => {
    saver.moved(at(0.1));
    window.dispatchEvent(new Event('pagehide'));
    expect(saved()).toHaveLength(1);
    saver.moved(at(0.2));
    await expect(saver.close()).resolves.toBe(true);
    expect(saved()).toHaveLength(2);
  });

  it('saves nothing for a book that was only opened', async () => {
    await expect(saver.close()).resolves.toBe(false);
    expect(saved()).toEqual([]);
  });

  it('tries again after a failure, with the newest place', async () => {
    vi.mocked(api.reportProgress).mockRejectedValueOnce(new Error('offline'));
    saver.moved(at(0.1));
    await vi.advanceTimersByTimeAsync(1_500);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(saved().map(({ recordedAt: _, ...body }) => body)).toEqual([
      { title: { type: 'book', id: 'b1' }, ...at(0.1) },
      { title: { type: 'book', id: 'b1' }, ...at(0.1) },
    ]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(saved()).toHaveLength(2);
  });
});
