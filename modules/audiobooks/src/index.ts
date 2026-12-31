/**
 * The audiobooks module (M24, issue #403): audiobookshelf-parity library
 * management. Slice A lands the file vocabulary the server's media-type
 * rules and the scanner (#404) build on; the module itself registers with
 * slice I (#411).
 */
export {
  AUDIO_EXTENSIONS,
  EBOOK_EXTENSIONS,
  IMAGE_EXTENSIONS,
  SIDECAR_EXTENSIONS,
  parseAudiobookFileRole,
} from './file-types.js';