/** What the file reader stores about a media file (issue #605). */

export interface FileDetails {
  /** ffmpeg's name for it, such as `matroska`, `mp4` or `flac`. WebM is `matroska` too. */
  container: string;
  /** Null when the file does not say, as in a raw stream. */
  durationMs: number | null;
  /** Of the whole file, in bits per second. */
  bitRate: number | null;
  /** The first picture track; covers do not count. */
  video: VideoTrack | null;
  audio: AudioTrack[];
  subtitles: SubtitleTrack[];
  /** For files without video. */
  tags: AudioTags | null;
  /**
   * The chapters embedded in the file (#405), relative to the file itself
   * and sorted by their start; null when the file carries none. The
   * audiobook scan folds them across a book's files.
   */
  chapters: FileChapter[] | null;
  /**
   * The OverDrive media markers the file's tags carry (#405), relative to
   * the file itself; null when the tag is absent or says nothing readable.
   * An audiobook's chapters come from these markers when every file
   * carries them, and from `chapters` otherwise.
   */
  overdriveMarkers: OverdriveMarker[] | null;
}

/** A chapter embedded in a file (#405), at times relative to the file. */
export interface FileChapter {
  startMs: number;
  /** Null when the file says no end; the scan fills it from the next chapter or the file's length. */
  endMs: number | null;
  title: string | null;
}

/** One OverDrive media marker (#405): a chapter name at its place in the file. */
export interface OverdriveMarker {
  title: string;
  /** Into the file, in ms, as the marker's time says it. */
  timeMs: number;
}

interface Track {
  /** The number of the track in the file, as ffmpeg counts. */
  index: number;
  /** ffmpeg's name for it, such as `hevc`, `eac3` or `hdmv_pgs_subtitle`. */
  codec: string | null;
}

export interface VideoTrack extends Track {
  profile: string | null;
  level: number | null;
  width: number | null;
  height: number | null;
  pixelFormat: string | null;
  bitDepth: number | null;
  /** Frames per second, such as 23.976. */
  frameRate: number | null;
  interlaced: boolean;
  /** Null for normal colors. HDR10+ counts as `hdr10`, which it contains. */
  hdr: 'hdr10' | 'hlg' | 'dolby_vision' | null;
  /** `fallback` is what a player without Dolby Vision sees; null when that is unusable. */
  dolbyVision: { profile: number | null; fallback: 'hdr10' | 'hlg' | 'sdr' | null } | null;
}

interface NamedTrack extends Track {
  /** As the file says it, mostly three letters such as `eng`; null when unknown. */
  language: string | null;
  name: string | null;
  default: boolean;
  commentary: boolean;
}

export interface AudioTrack extends NamedTrack {
  profile: string | null;
  channels: number | null;
  /** Such as `5.1(side)`. */
  channelLayout: string | null;
  sampleRate: number | null;
  bitRate: number | null;
  /** Describes the picture for people who cannot see it. */
  audioDescription: boolean;
}

export interface SubtitleTrack extends NamedTrack {
  forced: boolean;
  hearingImpaired: boolean;
}

export interface AudioTags {
  title: string | null;
  artist: string | null;
  album: string | null;
  albumArtist: string | null;
  genre: string | null;
  /** As written: a year, or a full date. */
  date: string | null;
  originalDate: string | null;
  track: number | null;
  trackTotal: number | null;
  disc: number | null;
  discTotal: number | null;
  compilation: boolean;
  hasPicture: boolean;
  /**
   * The rest ride in for the audiobooks module (#405), which reads a
   * book's title, credits, synopsis and identifiers off the audio files'
   * own tags; the music module leaves them alone.
   */
  /** ID3's TIT3: an audiobook's subtitle. */
  subtitle: string | null;
  /** ID3's TCOM: an audiobook's narrators. */
  composer: string | null;
  publisher: string | null;
  /** The synopsis, from the description or the comment tag, whichever the file has. */
  description: string | null;
  /** As written: a language name or code, as the file carries it. */
  language: string | null;
  isbn: string | null;
  asin: string | null;
  series: string | null;
  seriesPart: string | null;
  /** ID3's TIT1, which audiobookshelf reads a series from when `series` is empty. */
  grouping: string | null;
  /**
   * MusicBrainz ids. `recording` is missing for MP3: Picard writes it to a frame
   * that ffmpeg does not read. `releaseTrack` is there, and leads to it.
   */
  musicBrainz: {
    recording: string | null;
    releaseTrack: string | null;
    release: string | null;
    releaseGroup: string | null;
    artists: string[];
    albumArtists: string[];
  };
}
