import { z } from 'zod';
import {
  LIBRARY_FILE_CANDIDATES,
  LIBRARY_FILE_REASON,
  type LibraryFileCandidates,
} from '@mediarr/shared';

const EPISODE = z.object({ season: z.number().int(), episode: z.number().int() });

/**
 * That a person chose the title of a file, as `library_files.choice` keeps it
 * (#645). The title is in `library_files.title_id`. An ignored file needs none:
 * its state says it, and the rest of its row stays as it was.
 */
export const STORED_CHOICE = z.object({
  /** For a TV file whose name does not say which episode it is. */
  episode: EPISODE.nullable(),
  /** What Undo brings back; null once it did. */
  before: z.object({
    state: z.enum(['unidentified', 'identified']),
    reason: LIBRARY_FILE_REASON.nullable(),
    candidates: LIBRARY_FILE_CANDIDATES.nullable(),
    /** The title it had, for a file that was moved from one to another. */
    titleId: z.string().nullable(),
    /** The episode that it was given, if it was. */
    episode: EPISODE.nullable(),
  }).nullable(),
  /** The title and its artist or author, when they came into the library with this choice. */
  addedTitleId: z.string().nullable(),
  addedCreatorId: z.string().nullable(),
  /** Whether the title it had is no longer looked for, because this was its last file. */
  stoppedMonitoring: z.boolean(),
});
export type StoredChoice = z.infer<typeof STORED_CHOICE>;

/** Null for none; one that cannot be read counts as none too. */
export function parseChoice(value: unknown): StoredChoice | null {
  return STORED_CHOICE.nullable().safeParse(value).data ?? null;
}

/** The guesses that are stored for a file; null for none, and for some that cannot be read. */
export const parseCandidates = (value: unknown): LibraryFileCandidates | null =>
  LIBRARY_FILE_CANDIDATES.nullable().safeParse(value).data ?? null;
