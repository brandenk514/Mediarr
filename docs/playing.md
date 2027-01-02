# Playing media

Mediarr plays the files in your media folders in the browser: films and series in a
video player, music in a bar at the bottom of the page, and books in a reader. Apps for
phones and TVs do not exist yet.

How the players are used is described with [movies](/modules/movies#watching),
[TV](/modules/tv#watching), [music](/modules/music#listening) and
[books](/modules/books#reading). This page is for whoever runs the server.

## Before the first film

1. [Mount your folders](/operations/deployment#media-download-paths) into the server
   container. To play files, Mediarr only needs to read them.
2. Add them under **Settings → Infrastructure → Media folders**, and wait for the scan.
   [Folders and file names](/media-folders) says which names are recognised.
3. Use [HTTPS](/operations/deployment#reverse-proxy-and-tls), or read
   [what to do without it](/operations/deployment#without-https).

ffmpeg, which reads and converts the files, is part of the server image.

## What plays in which browser

Mediarr asks the browser what it can play and does as little as possible for each file:

1. It sends the **file as it is**.
2. If only the container does not fit, such as MKV in Safari, it **repacks** the same
   picture and sound while you watch.
3. If the browser does not know the sound, it **converts the sound** and leaves the
   picture as it is.
4. Only if the browser does not know the picture, it **converts the picture**. This is
   the one that needs a strong server.

What to expect from current versions:

| In the file | Chrome | Edge | Firefox | Safari |
|---|---|---|---|---|
| **MKV** | newer versions | newer versions | newer versions | repacked |
| **MP4** | yes | yes | yes | yes |
| **H.264** | yes | yes | yes | yes |
| **HEVC (H.265)** | depends on the device | depends on the device | depends on the device | yes |
| **AV1** | yes | yes | yes | depends on the device |
| **VP9** | yes | yes | yes | yes |
| **AAC, MP3, FLAC, Opus** | yes | yes | yes | mostly |
| **Dolby Digital (AC-3, E-AC-3)** | converted | yes | converted | yes |
| **DTS, TrueHD** | converted | converted | converted | converted |

**Depends on the device** means that the browser plays it only with the right hardware or
system: HEVC in Chrome, Edge and Firefox mostly needs a graphics chip that can decode it,
and AV1 in Safari a newer Apple chip, such as the M3 or the one in the iPhone 15 Pro. Where
it is missing, Mediarr converts the picture.

::: info Where this table comes from
From the browser tables of [Can I use](https://caniuse.com/hevc) and
[Jellyfin](https://jellyfin.org/docs/general/clients/codec-support/), in January 2027.
Mediarr itself was tried in Chromium only, not in Firefox or Safari. It does not use
the table, but asks each browser.
:::

Chrome, Edge and Firefox on an iPhone or iPad usually behave like Safari, because Apple
gives them the same engine.

Some things never play as they are:

- **H.264 in 10 bits**, common for anime, is converted in most browsers.
- **Older formats** such as MPEG-2, VC-1 and DivX, and all AVI files, are converted.
- **Dolby Vision** plays when the file also has an HDR10 or HLG picture inside. Without one
  (profile 5), Mediarr can neither play nor convert it.
- **DVD and Blu-ray folders** (`VIDEO_TS`, `BDMV`) are found, but a film in several files
  does not play as one: Mediarr plays only one of them.
- **Books:** EPUB and PDF can be read. Other formats and copy-protected books cannot.

Choosing another audio track, a lower quality, or subtitles that are pictures (PGS or
VobSub, as on discs) makes Mediarr convert or repack a file that the browser could play.
Subtitles that are text cost nothing.

## What converting costs

**Processor.** Repacking and converting the sound take next to nothing. A picture takes
several processor cores for as long as someone watches: about 2 for a film in 1080p and 3
for one in 4K with HDR, on the computer where it was
[measured](/operations/deployment#resource-notes). If the server is too slow for that, the
film stops again and again to load.

**Disk.** Mediarr works about a minute and a half ahead of the viewer and deletes what
they have seen, so a whole film is never on the disk. The parts are in `/tmp` of the
server container unless you set
[`CONVERSION_DIR`](/operations/deployment#resource-notes).

**Limits.** Under **Settings → General → Playing videos**, an admin sets how many pictures
are converted at once and how much disk space all conversions may take together. Whoever
presses Play after the limit is reached is asked to try again later.

To convert less, without touching the server:

- Watch in a browser that knows the format. HEVC from a 4K disc often plays as it is in
  Safari on a Mac, or in Edge on a PC with a newer graphics chip.
- Set up [quality profiles](/modules/movies#quality-profiles) for 1080p if nobody has a 4K
  screen.

### With a graphics card

Mediarr can leave part of the work to an NVIDIA, AMD or Intel chip. **Nobody has tried this
on real hardware yet.** It is off by default, and the processor takes over when the card
fails. See [converting with a graphics card](/operations/deployment#converting-with-a-graphics-card)
for the setup.

## Behind a reverse proxy

The [nginx example](/operations/deployment#reverse-proxy-and-tls) works for playing too.
Three things matter with other proxies, or if you have changed the settings:

- **Buffering:** a proxy that stores answers before it passes them on writes large parts
  of a film to its disk. nginx does not do that here, because Mediarr sends
  `X-Accel-Buffering: no` with everything it plays. Other proxies may need a setting for it.
- **Timeouts:** the server may need up to 40 seconds before the first part of a converted
  film is ready. Let the proxy wait at least 60 seconds for an answer, which is what nginx
  does by default.
- **Range requests:** browsers ask for parts of a file, with `Range` and `If-Range`. The
  proxy has to pass these on, and must not cache anything under `/api/`. Otherwise
  jumping to another place in the film is slow or does not work.

A 4K film copied from a disc can need 100 Mbit/s or more. Away from home, the upload of your
internet connection is often the limit: the **Quality** button in the player offers smaller
pictures, which the server has to convert.

## When something does not play

The player says why it stopped. An admin is told more than other users when the cause is
in a media folder.

| What you see | What to check |
|---|---|
| There is no **Play** button, or "Mediarr has not found a file for this title" | Is the file under **Settings → Unmatched files**? Is its folder [mounted and added](/media-folders), and has the scan finished? |
| "The file is not where Mediarr last saw it" | Scan the media folder again. |
| "Mediarr is not allowed to read this file" | The user with the UID 1000 has to be able to read the file and open its folders. |
| "The media folder is not answering" | Is the disk or network drive connected? |
| "Mediarr cannot read this file", or "This browser stopped playing the video" | Play the file with another program, such as VLC. If it stops there as well, it is damaged. If not, try a lower quality or another browser. |
| "Mediarr cannot play or convert the format of this video" | Probably Dolby Vision without an HDR10 or HLG picture. Another version of the file is the only way. |
| "The server is already converting as many videos as it may" | Wait, or raise the limit under **Settings → General → Playing videos**. |
| "The server is taking too long to convert this video", or it keeps stopping to load | The processor is too slow for this picture. Choose a lower quality, or see [what converting costs](#what-converting-costs). |
| "The server's disk is too full", or "Mediarr cannot write to its folder" | Free space where [`CONVERSION_DIR`](/operations/deployment#resource-notes) is. The user with the UID 1000 has to be able to write to it. |
| Jumping within a film does not work, only behind your proxy | [Range requests and buffering](#behind-a-reverse-proxy) |
| The picture is fine, but there is no sound | Is the sound on in the player and the tab? Choose another audio track under **Subtitles and audio**. |

The log of the server has more: `docker compose logs server`. If you
[report a problem](https://github.com/brandenk514/Mediarr/issues), say which browser and
device it is, and what is in the file. This prints it, with the path as the server sees it:

```bash
docker compose exec server ffprobe -hide_banner "/data/media/movies/Film (1970)/Film (1970).mkv"
```

## Privacy

Everything about playing stays in your own database. Mediarr sends nobody what you watch,
listen to or read.

**What is stored for each user**

- For each episode, movie, album and book: where they stopped, when that was, whether it
  was played, and when it was last played. There is no list of every single time.
- What they marked as **Not interested**, their watchlist and their requests.
- The languages they chose for sound and subtitles, and how the book reader looks.
- Their e-readers, and what was sent to them.

Who is playing something right now is only kept in memory, and forgotten when they stop.

**Who can see it**

- **Other users** see none of it. Each user sees only their own progress, marks and
  watchlist.
- **Admins** see everyone's requests. No page shows them what someone else watched.
- **Whoever runs the server** can find out. The progress is in the database and in every
  [backup](/operations/backups), and any admin can download backups. The logs of the
  server and of the web container have the network address of the browser and the URL of most
  requests. Those hold the ids of titles and **what someone typed into a search**, so look
  through a log before you share it.

**Pictures** that Mediarr has not stored itself, such as those on Discover, come straight
from TMDB, the Cover Art Archive or Open Library. Those services see the network address of
the browser and which pictures it loads.

**Deleting it:** deleting a user under **Settings → Users** deletes all of the above.
Older backups still have it.
