# Movies module

Movie library tracking — the Radarr-parity module. It watches the movie
files in your media folders, keeps a tracked movie database on top,
and tells you what is missing and what is worth upgrading.

## What you need

- A **media folder** with your movies
  ([folders and file names](/media-folders#movies)).
- **`TMDB_API_KEY`** for metadata (search, movie details). Without it,
  metadata routes answer `provider_not_configured` — everything else keeps
  working.
- At least one **indexer** (Torznab/Newznab/RSS/scraper) for release search — optional.

## Library and tracking

- **Movies** shows the library as a grid of covers with a search. A movie opens in
  a pop-up over the page, with **Resume** or **Play**, its description, cast and
  similar titles, and a **Manage** tab for admins.
- **Monitored** flag per movie, in the Manage tab. Monitored movies feed the
  **Wanted** view.
- **Collections**: TMDB collections (franchises) are tracked with their
  member movies; each collection can be monitored from the
  Manage tab of its movies.
- A movie has its file while that file is in one of your media folders. When it
  disappears there, the movie counts as missing.
- **Remove**: an admin can take a movie that was added by mistake out of the
  library, in the Manage tab. Only without files, because the next scan would
  bring it back and Mediarr deletes no media, and not while a download for it
  is running.

## Watching

![The video player on a still of Metropolis, with the position in the film and the buttons below](/screenshots/player.webp)

**Play** in a movie's pop-up opens the video player, and **Resume** goes on
where you stopped, on any device. Space plays and pauses, the left and right
arrow keys skip 10 seconds, up and down change the volume, and Escape goes back.

Mediarr plays the file from your media folders as it is when the browser knows
its format. If not, it converts as little as possible while you watch, usually
only the sound (Dolby and DTS). Converting the picture, such as HEVC in most
browsers, takes far more of the server's processor, so an admin limits it in
**Settings → General → Playing videos** (see
[resource notes](/operations/deployment#resource-notes)). A 4K picture that has to
be converted is shown in 1080p, and HDR in normal colors. Dolby Vision files
without an HDR10 or HLG picture inside cannot be converted. [Playing media](/playing) has
a table of browsers and formats, and what to check when a movie does not play.

The **Quality** button in the player offers smaller pictures, for a slow
connection. It is remembered for the device.

## Missing and wanted

**Wanted**, at the top of the Movies page, has two lists:

- **Missing**: monitored movies that are out and have no file. **Get** searches for
  one right away, **Get all** for the whole list.
- **Better version available**: movies whose file ranks below the best quality of
  their quality profile. **Upgrade** looks for a better one.

## Metadata (TMDB)

- **Replace match**, in the Manage tab, gives a movie another TMDB entry when it was
  matched to the wrong one. It is called **Identify** while there is no match.
- Details, pictures and release dates are refreshed **every day** when a TMDB key is
  configured, or at once with **Refresh details** next to Movies under
  **Settings → Activity**. New movies that a scan finds get theirs right after it.

## Quality profiles

Movie quality profiles decide what "good enough" means and drive the wanted
list's upgrade candidates. Every movie starts on the seeded **Any** profile,
which cannot be deleted and is the fallback whenever an assignment is
missing. Editing, deleting, or reassigning a profile automatically enqueues
a **regrade** job that re-grades stored movie qualities.

## Naming

Movie naming formats are configurable with a live **preview** (`{movie}`,
`{year}` placeholders).
[Download import](/architecture#downloads) names the files it places with
this format. Files already in your library are never renamed.

## Release search and grabbing

**Search releases**, in the pop-up of a movie, asks your configured indexers for
releases of it. Admins can **grab** a result, which sends it to a download client,
and see the movie's grab history in the Manage tab. The release that Mediarr
would take by itself comes first, marked **Best release**.

Monitored movies without a file are also searched for **automatically**.
Better versions are not: press **Upgrade** for those. See
[Downloads](/architecture#downloads) for how auto-search and import work.

## How files are matched

A scan of your media folders lists the files, and Mediarr finds out which movie each
one is, from an id in the names, a `.nfo` file next to it, or the title and the
year. A file that fits more than one title is never guessed: it waits under
[unmatched files](/architecture#unmatched-files) until you say what it is.

## UI surface

| Route | What it shows |
|---|---|
| `/movies` | The library, and **Wanted**: missing movies and better versions |
| `/movies/:id` | Movie in a pop-up: playing, description, cast; Manage tab with quality profile, match, files, release search and grabs |
| `/settings/movies` | Quality profiles and file names |

Reads are available to any signed-in user; refresh, regrade,
grabs, naming, identify, removal, monitored toggles, and profile assignment are
**admin-only** (the movie settings tab and the Manage tab — module settings
follow the [settings architecture](/architecture#settings-architecture)).

## Limits worth knowing

- Files already in your library are never renamed.
- TMDB only.
- The quality of a file comes from its name, such as `1080p BluRay`. Without both a
  resolution and a source in the name, the file has no quality.