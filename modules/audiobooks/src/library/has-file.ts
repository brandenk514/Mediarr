import { sql, type SQL } from 'drizzle-orm';
import { schema } from '@mediarr/db';

/**
 * The has-file rule (issue #638) for audiobooks: a book has a file when one
 * of its AUDIO files is on disk and the scanner has not marked it gone. The
 * books library's files live in the shared library_files table (#661), with
 * the book's own facts beside them; a file the scanner marked gone (#637 —
 * a second scan missed it) is no file (#639 review), and a file that comes
 * back clears the mark itself, so the book counts again by itself.
 *
 * Covers, ebooks and sidecars do not make a book present in the library —
 * the audio files are what plays (#411's missing-files filter and the
 * Home row mean the rule by it). The movies, music and TV modules carry
 * the same rule for their own tables; the modules are self-contained
 * workspaces, so it is duplicated deliberately.
 */
export function audiobookHasFile(): SQL {
  const books = schema.audiobooks;
  return sql<boolean>`exists (
    select 1
    from audiobook_files af
    join library_files lf on lf.id = af.library_file_id
    where af.book_id = ${books.id} and af.role = 'audio' and lf.gone_at is null
  )`;
}