/**
 * The audiobooks module (M24, issue #403): audiobookshelf-parity library
 * management. Slice A lands the file vocabulary the server's media-type
 * rules and the scanner (#404) build on; slice B (#404) adds the folder
 * naming rules and the book grouping the scan runs; slice C (#405) adds
 * the metadata readers — the sidecar parsers, the tag mapping and the
 * chapter merge the read step folds —; slice D (#406) adds the scan-unit
 * rule the folder watcher runs; slice E (#407) adds the online metadata
 * provider — the Audnexus client, the provider interface and the series
 * position cleaning —; slice F (#408) adds the description
 * sanitizer the editing routes write through; the module itself
 * registers with slice I (#411).
 */
export {
  AUDIO_EXTENSIONS,
  EBOOK_EXTENSIONS,
  extensionOf,
  IMAGE_EXTENSIONS,
  SIDECAR_EXTENSIONS,
  parseAudiobookFileRole,
} from './file-types.js';
export type { AudiobookNameOptions, AudiobookNameParse } from './folder-name.js';
export { parseAudiobookName, parseDiscFolderName, parseTrackNumber, splitCredits } from './folder-name.js';
export type {
  AudiobookFolderFacts,
  AudiobookGroup,
  AudiobookGroupFile,
  AudiobookGroupOptions,
  AudiobookPlayableFile,
  AudiobookStoredPlayableFile,
} from './grouping.js';
export {
  groupAudiobookFiles,
  orderAudiobookFiles,
  orderAudiobookFilesByStoredOrder,
  parseAudiobookFolderPath,
  parseAudiobookPathNumbers,
} from './grouping.js';
export { audiobookScanUnit } from './scan-unit.js';
export { sanitizeAudiobookDescription } from './sanitize.js';
export { createAudnexusClient } from './metadata/audnexus.js';
export type {
  AudnexusClientOptions,
  AudnexusFetch,
  AudnexusFetchResponse,
} from './metadata/audnexus.js';
export { AudiobookMetadataError } from './metadata/types.js';
export type {
  AudiobookMetadataErrorReason,
  AudiobookMetadataProvider,
} from './metadata/types.js';
export { parseSeriesPosition } from './metadata/series-position.js';
export type {
  AudiobookAudioTagFacts,
} from './reading/audio-tags.js';
export { parseAudiobookAudioTags } from './reading/audio-tags.js';
export type {
  AudiobookChapterInput,
  AudiobookChapterSet,
  AudiobookMetadata,
} from './reading/metadata.js';
export {
  dedupeNames,
  emptyAudiobookMetadata,
  foldAudiobookMetadata,
  parseGenresString,
  parseSeriesString,
} from './reading/metadata.js';
export type { AudiobookFileChapterFacts } from './reading/chapters.js';
export { mergeAudiobookChapters } from './reading/chapters.js';
export { findAudiobookSidecars } from './reading/sidecars.js';
export type { AudiobookSidecarPaths } from './reading/sidecars.js';
export { parseAudiobookMetadataJson } from './reading/metadata-json.js';
export { parseAudiobookNfo } from './reading/nfo.js';
export { parseAudiobookOpf } from './reading/opf.js';