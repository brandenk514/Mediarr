/**
 * What the clients of MusicBrainz and OpenLibrary know already or are asking
 * for right now. Both answer about one request a second, for the whole server,
 * so nothing is asked twice, or for somebody who has gone.
 */
export interface ProviderLookups {
  /**
   * The answer for this address: a recent one, the one that another caller is
   * waiting for, or a new one from `load`. Failures are not kept.
   *
   * `signal` says that this caller has gone. Once all of them have, the signal
   * that `load` got is aborted. A caller without one never goes.
   */
  get<T>(
    url: string,
    load: (abandoned: AbortSignal) => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T>;
}

export interface ProviderLookupsOptions {
  now: () => number;
  /** How long an answer is good for. */
  ttlMs: number;
  maxEntries?: number;
}

/** Answers kept at once: every search text makes new ones. */
const DEFAULT_MAX_ENTRIES = 500;

interface Lookup {
  answer: Promise<unknown>;
  callers: number;
  abandon: () => void;
}

export function createProviderLookups({
  now,
  ttlMs,
  maxEntries = DEFAULT_MAX_ENTRIES,
}: ProviderLookupsOptions): ProviderLookups {
  const kept = new Map<string, { expiresAt: number; value: unknown }>();
  const underWay = new Map<string, Lookup>();

  function keep(url: string, value: unknown): void {
    // At the end, so that the first one is always the oldest.
    kept.delete(url);
    for (const [other, { expiresAt }] of kept) {
      if (expiresAt > now() && kept.size < maxEntries) break;
      kept.delete(other);
    }
    kept.set(url, { expiresAt: now() + ttlMs, value });
  }

  function start<T>(url: string, load: (abandoned: AbortSignal) => Promise<T>): Lookup {
    const controller = new AbortController();
    const forget = () => {
      if (underWay.get(url) === lookup) underWay.delete(url);
    };
    const lookup: Lookup = {
      callers: 0,
      abandon() {
        // Whoever asks from now on needs a lookup of their own.
        forget();
        controller.abort();
      },
      answer: load(controller.signal)
        .then((value) => {
          keep(url, value);
          return value;
        })
        .finally(forget),
    };
    underWay.set(url, lookup);
    return lookup;
  }

  return {
    async get<T>(
      url: string,
      load: (abandoned: AbortSignal) => Promise<T>,
      signal?: AbortSignal,
    ): Promise<T> {
      signal?.throwIfAborted();
      const known = kept.get(url);
      if (known !== undefined && known.expiresAt > now()) return known.value as T;
      const lookup = underWay.get(url) ?? start(url, load);
      lookup.callers += 1;
      signal?.addEventListener(
        'abort',
        () => {
          lookup.callers -= 1;
          if (lookup.callers === 0) lookup.abandon();
        },
        { once: true },
      );
      return lookup.answer as Promise<T>;
    },
  };
}
