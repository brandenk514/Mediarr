/**
 * The audiobooks module (M24, issue #403): audiobookshelf-parity library
 * management. Slice A lands the file vocabulary the server's media-type
 * rules and the scanner (#404) build on; slice B (#404) adds the folder
 * naming rules and the book grouping the scan runs; the module itself
 * registers with slice I (#411).
 */
export {
  AUDIO_EXTENSIONS,
  EBOOK_EXTENSIONS,
  IMAGE_EXTENSIONS,
  SIDECAR_EXTENSIONS,
  parseAudiobookFileRole,
} from './file-types.js';
export type { AudiobookNameOptions, AudiobookNameParse } from './folder-name.js';
export { parseAudiobookName, parseDiscFolderName, parseTrackNumber, splitCredits } from './folder-name.js';
export type { AudiobookGroup, AudiobookGroupFile, AudiobookGroupOptions } from './grouping.js';
export { groupAudiobookFiles } from './grouping.js';