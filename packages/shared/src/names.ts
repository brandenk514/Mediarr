/**
 * How a tracked name looks once it has been on disk. The download import
 * writes artist, album, author and book names as folder and file names, and
 * the library import reads them back from the path, so both sides need the
 * same rule: "AC/DC" is placed as "AC DC".
 */

// Characters illegal (or awkward) in filenames on Windows, macOS and
// Linux, plus DEL — the same strip the module naming renderers apply.
// eslint-disable-next-line no-control-regex -- intentional \x00-\x1f + \x7f strip: control and delete characters are illegal in filenames on every supported OS
const UNSAFE_PATH_CHARACTERS = /[\\/:*?"<>|\u0000-\u001f\u007f]/g;
const SPACE_RUN = / {2,}/g;

/** Filesystem-safe name: illegal characters become spaces, runs collapse, ends trim. */
export function toPlacedName(name: string): string {
  return name.replaceAll(UNSAFE_PATH_CHARACTERS, ' ').replace(SPACE_RUN, ' ').trim();
}

/**
 * The rows a name read back from disk can mean: the exact matches, or else
 * the rows whose placed name it is. An exact match always wins, so a row
 * really called "AC DC" is never mistaken for "AC/DC".
 */
export function matchPlacedName<T>(
  rows: readonly T[],
  name: string,
  nameOf: (row: T) => string,
): T[] {
  const exact = rows.filter((row) => nameOf(row) === name);
  return exact.length > 0 ? exact : rows.filter((row) => toPlacedName(nameOf(row)) === name);
}

/**
 * Two titles with the same key are one title to the library import, or to a
 * reader: they differ at most in case and in characters a path cannot hold.
 */
export function titleKey(title: string): string {
  return toPlacedName(title).toLowerCase();
}
