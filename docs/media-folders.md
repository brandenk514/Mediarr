# Folders and file names

Mediarr finds out from names, tags and small files next to your media what each file
is. Most libraries that are sorted into folders need no changes. This page shows what
Mediarr recognises, what it skips, and what to do about the rest.

Mediarr does not rename or move the files that you already have. Only
[downloads that it imports](/architecture#downloads) get names from it.

## One folder for each media type

Give each kind of media a folder of its own:

```text
/data/media
├── movies
├── tv
├── music
└── books
```

[Mount them](/operations/deployment#media-download-paths) into the server container,
then add each one under **Settings → Infrastructure → Media folders** with its media
type.

- **Several folders** for one media type are fine, such as one on each disk.
- **Movies and series in the same folder** do not work, because a media folder has one
  type. Media folders cannot be inside each other either.
- **Add a TMDB key first.** Without `TMDB_API_KEY`, movies and series are named after
  their files and folders, and have no pictures or descriptions. Episodes that are
  numbered only by a date, or without a season, stay unmatched.

A folder is scanned as soon as you add it. After that, Mediarr watches it for changes
and scans it every day at 04:00. Both can be changed under **Finding new files** on
the same page. Some network drives do not report changes, so keep the schedule on.

## Movies

```text
movies
├── Metropolis (1927)
│   ├── Metropolis (1927).mkv
│   └── Metropolis (1927).en.srt
├── The Kid (1921) {tmdb-10098}
│   └── The Kid.mkv
├── The General (1926)
│   ├── The General (1926) 1080p BluRay.mkv
│   └── The General (1926) 720p WEB-DL.mkv
└── Nosferatu (1922).mkv
```

- **Title and year** are enough, in the name of the file or its folder. Names like
  `Safety.Last.1923.1080p.BluRay.x264.mkv` work too. Without a year, a title that
  several movies have stays unmatched.
- **An id is certain:** `{tmdb-10098}` or `{imdb-tt0012349}`, in the name of the folder
  or the file. The forms `[tmdbid-10098]` and `[tmdbid=10098]` work as well.
- **A `.nfo` file** comes before the names. It is called like the movie's file, or
  `movie.nfo` in a folder with one movie.
- **Several files of one movie** are kept as versions, and the best quality is used. That
  goes for the parts of a split movie too (`pt1`, `pt2`), so only one of them plays: join
  them into one file.
- **DVD and Blu-ray folders** (`VIDEO_TS`, `BDMV`) take the title from the folder that
  they are in.

## TV

```text
tv
└── Sherlock Holmes (1954)
    ├── Season 01
    │   ├── Sherlock Holmes - S01E01 - The Case of the Cunningham Heritage.mkv
    │   ├── Sherlock Holmes - S01E02-E03.mkv
    │   └── 1x04.mkv
    └── Specials
        └── Sherlock Holmes - S00E01.mkv
```

- **One folder for each series** works best. The year, or a country as in
  `The Office (US)`, tells series with the same name apart.
- **An id is certain** here too: `{tvdb-…}`, `{tmdb-…}` or `{imdb-…}`, or the forms with
  square brackets, in the name of the series' folder. Next comes a `tvshow.nfo` in that
  folder, and then the name.
- **Episodes** can be `S01E01`, `1x01`, several in one file (`S01E02-E03`), or a date
  (`2024-03-15`). In a season folder, a number alone is enough (`05 - Title.mkv`).
- **Specials** go in `Specials` or `Season 00`.
- **A number without a season**, as anime often has, counts only when it can mean just
  one episode.

## Music

```text
music
├── Bessie Hall
│   ├── First Light (1999)
│   │   ├── 01 - Morning.flac
│   │   └── 02 - Noon.flac
│   └── Long Road (2003)
│       ├── CD1
│       │   └── 01 - Mile One.flac
│       └── CD2
│           └── 01 - Mile Two.flac
└── unsorted
    └── anything.flac   (found by its tags)
```

- **Tags come first.** A file with the artist, album, title and track number in its
  tags is recognised wherever it is. MusicBrainz ids, which Picard writes, are used
  when they are there.
- **Names fill in what the tags miss**, from `Artist/Album (Year)/01 - Title` or
  `Artist - Album - 01 - Title`. Without tags, an album needs a folder for the artist
  and one for the album.
- **Compilations** go under "Various Artists". An album artist in the tags decides
  whose album it is. Without one, a folder whose tracks are by different artists counts
  as a compilation.

## Books

```text
books
├── Andy Weir
│   └── Project Hail Mary (2021)
│       ├── Project Hail Mary.epub
│       └── Project Hail Mary.mobi
└── Mary Shelley
    └── Frankenstein (12)
        ├── Frankenstein - Mary Shelley.azw3
        └── metadata.opf
```

- **An ISBN is certain.** Mediarr reads it from an EPUB, or from a `metadata.opf` file
  that Calibre keeps next to a book.
- **Otherwise the title and the author count:** first from that file, then from the EPUB
  or PDF, and then from the names, as `Author/Title (Year)/…` or `Author - Title`.
  For all other formats only the `.opf` file and the names say anything.
- **Put the year of a classic in the folder's name**, as in `Pride and Prejudice (1813)`.
  OpenLibrary lists many classics several times, and Mediarr tells them apart by the year.
  The year in an `.opf` file comes first, then the folder's, then the one inside an EPUB,
  which is often only the year of that edition. When several entries have the same year,
  Mediarr takes the one with the most editions. A classic still waits for your choice when
  the year fits none of the entries.

Audiobooks and podcasts have no pages in Mediarr yet.

## File types

| Media type | Extensions |
|---|---|
| Movies, TV | `mkv` `mp4` `m4v` `avi` `mov` `wmv` `webm` `mpg` `mpeg` `ts` `m2ts` `mts` `vob` `flv` `3gp` `ogv` `iso` `divx` `asf` `rmvb` |
| Music | `flac` `alac` `m4a` `wav` `aiff` `aif` `mp3` `aac` `ogg` `oga` `opus` `wma` `ape` `wv` `mpc` `dsf` `dff` |
| Books | `epub` `pdf` `mobi` `azw` `azw3` `azw4` `fb2` `kfx` `lit` `lrf` `pdb` `prc` `djvu` `cbz` `cbr` `cb7` `cbt` |

Mediarr finds all of these. Not every one can be opened in it: see
[watching](/modules/movies#watching), [listening](/modules/music#listening) and
[reading](/modules/books#reading).

**Subtitles** next to a video are shown in the player when they are called like it:
`Metropolis (1927).srt`, `Metropolis (1927).en.srt` or
`Metropolis (1927).en.forced.srt`. The types are `srt`, `ass`, `ssa` and `vtt`.

**Covers** in your folders are used too: see [covers](/architecture#covers).

## What is skipped

- Hidden files and folders, whose names start with a dot.
- A folder with an empty file called `.ignore` in it, with everything inside. Use this
  for folders that Mediarr should leave alone. Jellyfin follows these files too, so it
  skips the folder as well. An `.ignore` file with text in it does not count in Mediarr.
- System folders of NAS devices, such as `@eaDir` and `#recycle`, and unfinished
  downloads.
- For movies and TV, samples, trailers and extras:
  - folders inside a title's folder that are called `Extras`, `Featurettes`,
    `Trailers`, `Behind The Scenes`, `Deleted Scenes`, `Interviews`, `Scenes`,
    `Shorts`, `Clips`, `Backdrops`, `Theme-Music`, `Samples` or `Other`;
  - files whose names end in `-trailer`, `-behindthescenes`, `-deletedscene` or
    `-featurette`, and those ending in `-deleted`, `-interview`, `-scene`, `-short`,
    `-clip`, `-extra` or `-other` when they are next to the video they belong to.

Links to other folders (symlinks) are followed only inside the media folder.

## Files without a match

Mediarr uses only a clear match, because a wrong one is hard to notice. All other files
wait under **Settings → Unmatched files**, with the reason. For each one, or for several
at once, you can:

- **choose the title**, from Mediarr's guesses or with a search. For movies and series
  you can also paste a TMDB or IMDb id.
- **fill in the episode**, when the name does not say it.
- **ignore it**, for a home video or anything else that is no title.

Your choice stays, also when the file is renamed or moved later. Nothing changes on the
disk, and **Undo** takes it back.

When a file got the wrong title, open that title and use **Wrong title** in its
**Manage** tab. When a whole movie or series was mistaken for another one, use
**Replace match** there.

## When something is missing

| What you see | What to check |
|---|---|
| "There is no such folder on the Mediarr server" | The path is the one inside the container, not the one on your machine. Check that the folder is [mounted](/operations/deployment#media-download-paths). |
| "Mediarr isn't allowed to read this folder" | The server runs as the user with the UID 1000, who needs to read the files and open the folders. |
| "Read-only" | Fine for watching. Imports of downloads need a folder that Mediarr can write to. |
| A file is not in the library and not under **Unmatched files** | Its type is not in the list above, or it is [skipped](#what-is-skipped). |
| "… files are gone" with the button **They are really gone** | Many files disappeared at once. Mediarr waits for you, in case a disk is disconnected. |
