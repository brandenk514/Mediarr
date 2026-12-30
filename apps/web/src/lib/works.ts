import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import { DISCOVER_SEARCH_MAX_LENGTH, type DiscoverWorkDto } from '@mediarr/shared';
import { api } from './api';
import { dateText } from './dates';
import { comingOn, DISCOVER_PATH, retry, useShownKinds, type WorkType } from './discover';
import { titleAddress } from './titles';

/**
 * Albums from MusicBrainz and books from OpenLibrary (#616), whether they are
 * in the library or not. Each has its own requests: one that is slow or down
 * must not hold up the other, nor TMDB.
 */

/** Where the page of the artist or author is. */
const CREATOR_PATH: Record<WorkType, string> = { album: 'artist', book: 'author' };

/** A title in the library has its own pop-up there. */
export function workAddress({
  type,
  providerId,
  libraryId,
}: Pick<DiscoverWorkDto, 'type' | 'providerId' | 'libraryId'>): string {
  return libraryId === null
    ? `${DISCOVER_PATH}/${type}/${providerId}`
    : titleAddress(type, libraryId);
}

export function creatorAddress(type: WorkType, id: string): string {
  return `${DISCOVER_PATH}/${CREATOR_PATH[type]}/${id}`;
}

export function creatorNames({ creators }: Pick<DiscoverWorkDto, 'creators'>): string {
  return creators.map(({ name }) => name).join(', ');
}

/** "1973 album", or when it comes out. */
export function workKindText(
  t: TFunction,
  language: string,
  work: Pick<DiscoverWorkDto, 'type' | 'kind' | 'releaseDate'>,
): string {
  const { type, kind, releaseDate } = work;
  // Only a full date can tell; a year alone may be the running one.
  const coming = releaseDate?.length === 10 ? comingOn(work) : null;
  if (coming !== null) {
    const date = dateText(coming, language);
    return kind === 'ep' ? t('works.newEp', { date }) : t('works.newAlbum', { date });
  }
  const year = releaseDate?.slice(0, 4);
  if (type === 'book') return year ? t('kinds.bookFrom', { year }) : t('kinds.book');
  if (kind === 'ep') return year ? t('kinds.epFrom', { year }) : t('kinds.ep');
  return year ? t('kinds.albumFrom', { year }) : t('kinds.album');
}

function useWorkQuery<T>(
  type: WorkType,
  key: readonly unknown[],
  load: (signal: AbortSignal) => Promise<T>,
  enabled = true,
) {
  const shown = useShownKinds();
  return useQuery({
    // Below `discover`: what the library has of them changes along with the rest.
    queryKey: ['discover', 'works', type, ...key],
    queryFn: ({ signal }) => load(signal),
    enabled: enabled && shown?.includes(type) === true,
    retry,
  });
}

/**
 * On top of the pause that starts a search. These providers answer about one
 * request a second for the whole server, so half a word is not worth one.
 */
const EXTRA_PAUSE_MS = 500;

/** The search for one kind. Use it in a component that has the text as its `key`. */
export function useWorkSearch(type: WorkType, query: string) {
  const [isPaused, setIsPaused] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setIsPaused(true), EXTRA_PAUSE_MS);
    return () => clearTimeout(timer);
  }, []);
  const q = query.slice(0, DISCOVER_SEARCH_MAX_LENGTH);
  return useWorkQuery(
    type,
    ['search', q],
    (signal) => api.discoverWorkSearch(type, q, signal),
    isPaused,
  );
}

export function useWork(type: WorkType, id: string) {
  return useWorkQuery(type, ['title', id], () => api.discoverWork(type, id));
}

export function useCreator(type: WorkType, id: string) {
  return useWorkQuery(type, ['creator', id], () => api.discoverCreator(type, id));
}
