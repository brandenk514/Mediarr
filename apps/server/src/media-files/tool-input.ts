/**
 * How ffmpeg's programs get a media file (issue #605). It is handed over open,
 * as descriptor 3, and `fd` is the only protocol allowed. So whatever the file
 * holds, they open no other file and no address, and the file's name never
 * becomes an argument.
 */

/**
 * The only formats ffmpeg's programs may open. Playlists, such as HLS, DASH and concat,
 * are left out: they name further files and addresses to open.
 */
const FORMATS = [
  // Video
  'matroska',
  'mov',
  'avi',
  'mpegts',
  'mpeg',
  'mpegvideo',
  'm4v',
  'h264',
  'hevc',
  'asf',
  'flv',
  'rm',
  'ogg',
  // Audio
  'mp3',
  'flac',
  'aac',
  'ac3',
  'wav',
  'w64',
  'aiff',
  'caf',
  'ape',
  'wv',
  'mpc',
  'mpc8',
  'tta',
  'tak',
  'dsf',
  'iff',
];

/** Before `INPUT_FILE`, with whatever else is said about the input in between. */
export const INPUT_LIMITS: readonly string[] = [
  ...['-protocol_whitelist', 'fd'],
  ...['-format_whitelist', FORMATS.join(',')],
];
export const INPUT_FILE: readonly string[] = ['-fd', '3', '-i', 'fd:'];
