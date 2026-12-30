import { describe, expect, it } from 'vitest';
import { markPlayed, moveTo, toStateDto, type ProgressState } from './rules.js';

const at = (minute: number) => new Date(Date.UTC(2026, 11, 29, 20, minute));
const HOUR = 3_600_000;
const video = (positionMs: number, durationMs: number | null = HOUR) => ({ positionMs, durationMs });

function state(values: Partial<ProgressState> = {}): ProgressState {
  return {
    ...{ positionMs: null, durationMs: null, place: null, fraction: null, playedAt: null },
    recordedAt: at(10),
    ...values,
  };
}

describe('moveTo', () => {
  it('keeps the position of a title that has not ended', () => {
    expect(moveTo(null, video(HOUR / 2), at(1))).toEqual(
      state({ positionMs: HOUR / 2, durationMs: HOUR, recordedAt: at(1) }),
    );
  });

  it('ignores what was recorded before or at the same moment', () => {
    expect(moveTo(state(), video(1), at(9))).toBeNull();
    expect(moveTo(state(), video(1), at(10))).toBeNull();
    expect(moveTo(state(), video(1), at(11))).not.toBeNull();
  });

  it('counts a title as played from 90 %, and then has no position', () => {
    expect(moveTo(null, video(HOUR * 0.9 - 1), at(1))?.playedAt).toBeNull();
    const played = state({ playedAt: at(1), recordedAt: at(1) });
    expect(moveTo(null, video(HOUR * 0.9), at(1))).toEqual(played);
    expect(moveTo(null, video(HOUR * 3), at(1))).toEqual(played);
  });

  it('cannot tell the end of a title of unknown length', () => {
    expect(moveTo(null, video(HOUR, null), at(1))).toMatchObject({
      positionMs: HOUR,
      playedAt: null,
    });
  });

  it('stays played through the credits, and when it is played again', () => {
    const played = state({ playedAt: at(10) });
    expect(moveTo(played, video(HOUR * 0.95), at(12))?.playedAt).toEqual(at(10));
    const again = moveTo(played, video(HOUR / 4), at(20))!;
    expect(again).toMatchObject({ positionMs: HOUR / 4, playedAt: at(10) });
    expect(moveTo(again, video(HOUR), at(50))).toMatchObject({ positionMs: null, playedAt: at(50) });
  });

  it('has nothing to come back to at the very start', () => {
    expect(moveTo(null, video(0), at(1))?.positionMs).toBeNull();
    expect(moveTo(null, { place: 'cover', fraction: 0 }, at(1))?.place).toBeNull();
  });

  it('follows a book by its place', () => {
    const reading = moveTo(null, { place: 'epubcfi(/6/4)', fraction: 0.5 }, at(1));
    expect(reading).toMatchObject({ place: 'epubcfi(/6/4)', fraction: 0.5, playedAt: null });
    expect(moveTo(reading, { place: 'end', fraction: 1.2 }, at(2))).toMatchObject({
      place: null,
      playedAt: at(2),
    });
  });
});

describe('the end of a book', () => {
  const read = (before: ReturnType<typeof moveTo>, fraction: number, minute: number) =>
    moveTo(before, { place: `at ${fraction}`, fraction }, at(minute));

  it('counts as read from 90 %, and keeps the place until the last page', () => {
    const near = read(null, 0.92, 1);
    expect(near).toMatchObject({ place: 'at 0.92', fraction: 0.92, playedAt: at(1) });
    expect(toStateDto(near)).toMatchObject({ place: 'at 0.92', progress: null, played: true });
    // Reading on is not reading it again.
    expect(read(near, 0.95, 2)).toMatchObject({ place: 'at 0.95', playedAt: at(1) });
    expect(read(near, 1, 2)).toMatchObject({ place: null, fraction: null, playedAt: at(1) });
  });

  it('can be reached a second time', () => {
    const again = read(read(null, 1, 1), 0.3, 2);
    expect(toStateDto(again)).toMatchObject({ progress: 0.3, played: true });
    expect(read(again, 0.93, 3)).toMatchObject({ playedAt: at(3) });
  });
});

describe('markPlayed', () => {
  it('drops the position, and keeps when a played title was finished', () => {
    expect(markPlayed(state({ positionMs: 5 }), true, at(20))).toEqual(
      state({ playedAt: at(20), recordedAt: at(20) }),
    );
    expect(markPlayed(state({ playedAt: at(5) }), true, at(20))).toEqual(
      state({ playedAt: at(5), recordedAt: at(20) }),
    );
  });

  it('takes back only that it was played', () => {
    expect(markPlayed(state({ playedAt: at(5) }), false, at(20))).toEqual(
      state({ recordedAt: at(20) }),
    );
    expect(markPlayed(state({ positionMs: 5 }), false, at(20))).toEqual(
      state({ positionMs: 5, recordedAt: at(20) }),
    );
  });

  it('beats an update from before, also when it was marked like that already', () => {
    for (const before of [state({ playedAt: at(5) }), state({ positionMs: 5 }), null]) {
      for (const played of [true, false]) {
        const marked = markPlayed(before, played, at(20));
        expect(moveTo(marked, video(HOUR / 2), at(19))).toBeNull();
        expect(moveTo(marked, video(HOUR), at(19))).toBeNull();
      }
    }
  });
});

it('tells how far along a title is, if it can', () => {
  expect(toStateDto(state({ positionMs: 15, durationMs: 60 })).progress).toBe(0.25);
  expect(toStateDto(state({ positionMs: 15 })).progress).toBeNull();
  expect(toStateDto(state({ place: 'p. 5', fraction: 0.5 })).progress).toBe(0.5);
  expect(toStateDto(null)).toMatchObject({ progress: null, played: false });
});
