import { isUtf8 } from 'node:buffer';

/** Keeps a byte order mark: dropping it would name another file. */
const decoder = new TextDecoder('utf-8', { ignoreBOM: true });

/**
 * A file name as it is stored. On Linux a name is bytes in any encoding, while
 * Postgres and Node's strings hold only valid text. Bytes that are not UTF-8
 * become U+FFFD and their value in hex, so that two such names stay apart.
 */
export function storedName(name: Buffer): { text: string; valid: boolean } {
  if (isUtf8(name)) {
    return { text: decoder.decode(name), valid: true };
  }
  let text = '';
  let position = 0;
  while (position < name.length) {
    const length = [1, 2, 3, 4].find(
      (bytes) =>
        position + bytes <= name.length && isUtf8(name.subarray(position, position + bytes)),
    );
    if (length === undefined) {
      text += `\uFFFD${name.toString('hex', position, position + 1).toUpperCase()}`;
      position += 1;
    } else {
      text += decoder.decode(name.subarray(position, position + length));
      position += length;
    }
  }
  return { text, valid: false };
}
