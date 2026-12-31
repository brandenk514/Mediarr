# Music module

Music library tracking — the Lidarr-parity module. It watches the music
files in your media folders and keeps a tracked
artist → album → track database on top, with metadata from MusicBrainz.

## What you need

- A **media folder** with your music
  ([getting started](/getting-started)). An older install can have a synced
  Plex or Jellyfin library until it
  [switches](/operations/upgrades#from-plex-or-jellyfin-to-media-folders).
- **No API key** — MusicBrainz is anonymous, so music metadata works out of
  the box. Mediarr self-throttles to MusicBrainz's rate limit (~1 request/s)
  and sends the required descriptive User-Agent; album covers come from
  your folders and files, or else from the Cover Art Archive
  ([covers](/architecture#covers)).
- At least one **indexer** (Torznab/Newznab/RSS/scraper) for release search — optional.

## Library and tracking

- **Music** has three views at the top: **Artists**, **Albums** and **Wanted**. An
  artist has a page with their albums. An album opens in a pop-up over the page,
  with its tracks by disc and a **Manage** tab for admins.
- **Monitored** flags at both levels: on the artist's page, and in the Manage tab
  of an album.
- **Wanted** has two lists: **Missing**, the monitored albums of monitored artists
  that lack files, and **Better version available**, the tracks whose format ranks
  below the best one of the artist's quality profile. **Get**, **Get all** and
  **Upgrade** search [right away](/architecture#downloads). Albums that are matched
  to a media server are not checked for missing tracks.

## Metadata (MusicBrainz)

- Artist search, artist details, album (release-group) details with editions,
  and edition details with track lists — all searchable from the UI and the
  API.
- Matching happens **during library import**; there is no manual-identify
  flow for music (the MusicBrainz ids Jellyfin/Plex carry are authoritative
  when present).
- A **daily** job looks up release dates, for albums that have none or whose date is
  recent or still to come, and the MusicBrainz ids of albums without one. It asks
  once a second, so it can take hours in a large library. New albums that a scan
  finds are looked up right after it. Titles and other details are not refreshed.

## Quality profiles

Lidarr-style: quality profiles are assigned **per artist**, and their albums
and tracks inherit the artist's profile. Every artist starts on the seeded
**Any** profile, which cannot be deleted and is the fallback whenever an
assignment is missing. Editing, deleting, or reassigning a profile
automatically enqueues a **regrade** job.

## Naming

Music naming formats are configurable with a live **preview**.
[Download import](/architecture#downloads) names the files it places with
this format. Files already in your library are never renamed.

## Release search and grabbing

**Search releases**, on the page of an artist and in the pop-up of an album, asks your
configured indexers. For an album, admins can **grab** a result, which sends it to a
download client, and see the grab history in the Manage tab.

Monitored albums with missing tracks, by a monitored artist, are also
searched for **automatically**, unless the album is already matched to an item in your
media server. Better versions are not: press **Upgrade** for those. See [Downloads](/architecture#downloads) for how auto-search and
import work.

## Library import

Admins trigger an **import** job that walks the synced media-server items
from your music libraries and attributes them:

1. The media server's MusicBrainz provider ids when present (Jellyfin
   exposes them),
2. otherwise path/filename parsing — patterns like
   `<artist> - <album> - <NN> - <title>` and `<artist>/<album> (<year])/`,
3. otherwise an exact-title match with a year tie-break (a surviving tie is
   reported `ambiguous_title`, never guessed),
4. otherwise new tracked artists/albums/tracks.

Track position and disc come from the media-server item's numbering,
durations from its runtime. Items that cannot be attributed are reported
with static reason codes (`no_file`, `no_artist`, `no_album`,
`no_track_number`, `ambiguous_title`).

::: info No audio-tag reading
Import parses paths and filenames only — it does not read ID3/Vorbis/FLAC
tags. Well-named libraries (the patterns above) attribute cleanly; messy
ones may need the media server's own MusicBrainz tagging to help.
:::

## Listening

![An album in a pop-up with its cover, Listen and the tracks, and the music bar at the bottom](/screenshots/album.webp)

**Listen** in an album's pop-up plays the album, and the button at a track
plays from that track on. The music goes on in a bar at the bottom while you
visit other pages, and ends when you sign out. Click the cover in the bar for
the full player with the track list, shuffle, repeat and volume. After a reload
the bar is back at the same track, paused. Starting a video pauses the music.

The buttons appear only for tracks whose file is in one of your media folders:
Mediarr links them when it scans the folder or imports a download. Music that was
only synced from a media server cannot be played. In an album, tracks without a file are skipped and
marked, and so are files that turn out to be damaged.

Browsers play FLAC, MP3, AAC, Ogg and WAV as they are. Formats that your
browser does not know, usually ALAC and WMA, are converted while you listen.

### With the phone locked

Track, cover and buttons are shown on the lock screen where the browser
supports it. Whether music goes on there is up to the phone's system:

| System | What to expect |
|---|---|
| Android | The browser may go on in the background. If it stops, exclude the browser from battery saving. |
| iPhone and iPad, in Safari | Goes on with the current track. Some versions of iOS do not start the next one until you unlock ([WebKit bug 173332](https://bugs.webkit.org/show_bug.cgi?id=173332)). Mediarr loads it ahead to help with that. |
| iPhone and iPad, from the home screen | Needs iOS 15.4 or later. The next track may not start and the lock screen's buttons may not respond until you open Mediarr again ([WebKit bug 261858](https://bugs.webkit.org/show_bug.cgi?id=261858), reported for iOS 16 and 17 and still open). Safari is the better choice. |

None of this was tested on real phones: the lines on iPhone and iPad come from
Safari's bug reports, the one on Android is an assumption.
On iPhone and iPad, use the volume buttons of the device: the browser does not
let a page change the volume.

## UI surface

| Route | What it shows |
|---|---|
| `/music` | Artists, albums, and **Wanted**: missing albums and better versions |
| `/music/artists/:id` | Page of an artist: albums, monitored, quality profile, release search |
| `/music/albums/:id` | Album in a pop-up: listening, tracks by disc; Manage tab with files, release search and grabs |
| `/settings/music` | Quality profiles (per artist) and file names |

Reads are available to any signed-in user; imports, regrade, grabs, naming,
monitored toggles, and profile assignment are **admin-only** (the music
settings tab and artist/album pages — module settings follow the
[settings architecture](/architecture#settings-architecture)).

## Limits worth knowing

- An album cannot be given another match by hand, only its files: **Wrong title** in
  the Manage tab moves them to another album.
- The library import from a media server reads no tags. A scan of your media
  folders does.
- Files already in your library are never renamed.