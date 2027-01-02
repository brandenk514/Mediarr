# Moving from Plex or Jellyfin

Mediarr reads the same folders as Plex or Jellyfin, and plays the files itself. It does
not connect to either of them. They can keep running next to it for as long as you like.

- **You are new to Mediarr:** start [below](#new-to-mediarr).
- **Your Mediarr was connected to Plex or Jellyfin:** go to
  [matching your library](#mediarr-was-connected-to-plex-or-jellyfin).

## What comes along

| | New to Mediarr | Mediarr was connected |
|---|---|---|
| Your files | Stay where they are, unchanged | Stay where they are, unchanged |
| Titles and their matches | Found again from the names of the files | Kept |
| Monitoring, quality profiles, requests and download history | Start from scratch | Kept |
| What people watched | Not brought over from Plex or Jellyfin | Only what was played in Mediarr itself |
| Playlists, collections and users of Plex or Jellyfin | Not brought over | Not brought over |

Before you switch off the old program: Mediarr plays in the browser, and has no apps for
phones or TVs yet. [Playing media](/playing) says what works in which browser.

## New to Mediarr

### 1. Mount the same folders

Follow [getting started](/getting-started), and set `MEDIARR_DATA_DIR` in `.env` to the
folder on your machine that holds both your media and your downloads. With `/srv/data`
there, which has `media/movies`, `media/tv` and `downloads` in it, Mediarr sees
`/data/media/movies` and `/data/media/tv`. The paths do not have to be the ones that Plex
or Jellyfin uses.

Choose this folder with downloads in mind, even if you add a download client only later:
Mediarr can import only what it sees, and another folder here changes the paths of all
media folders that you have added.

When media and downloads have no folder in common, when they are on several disks, or to
let Mediarr only read your media, use a
[`compose.override.yml`](/operations/deployment#media-on-several-disks).

Mediarr runs as the user with the UID 1000. If Plex or Jellyfin runs as another user,
check that this one can read the files too.

### 2. Look at the names

Names that Plex and Jellyfin recognise mostly work in Mediarr too, with ids such as
`{tmdb-603}` from Plex and `[tmdbid-603]` from Jellyfin. All of it is in
[folders and file names](/media-folders). Four things are different:

- **Matches that you corrected by hand** are stored in Plex or Jellyfin, where Mediarr
  cannot see them. Put the id in the name of the folder, or choose the title in Mediarr
  later. Mediarr also reads the `.nfo` files that Jellyfin writes next to your files with
  the option **Nfo saver** in the settings of a library. Turning it on is not enough for
  titles that Jellyfin has already: it writes theirs only when you refresh them with
  **Replace all metadata**, which can overwrite what you changed by hand. Check that the
  `.nfo` files are there before you rely on them.
- **Movies in several files**, such as `Film (1970) - pt1.mkv` and `Film (1970) - pt2.mkv`,
  are not joined. Mediarr takes the parts for versions of the same movie and plays only
  one of them. Join them into one file first, for example with MKVToolNix.
- **Optimized versions** of Plex are in folders called `Plex Versions`. Mediarr takes
  them for further copies of your files, and cannot tell which series an episode in them
  is from. To leave them out, put an empty file called `.ignore` into each of these
  folders before you add yours to Mediarr:

  ```bash
  find /srv/data/media -type d -name "Plex Versions" -exec touch {}/.ignore \;
  ```

- **A `.plexignore` file** is not read. Use an empty `.ignore` file in the folder instead.

### 3. Add the folders

Choose **Add a media folder** on Home, and add one folder for each media type. Mediarr
scans them right away. Looking up every title can take hours in a large library, and
you can use Mediarr in the meantime.

### 4. Go through the unmatched files

Files that Mediarr is not sure about wait under **Settings → Unmatched files**. Choose
their titles, or have Mediarr ignore them: see
[files without a match](/media-folders#files-without-a-match).

Do this before you add indexers and a download client. Titles from your folders are
monitored, so from then on Mediarr looks by itself for what they lack, such as missing
episodes. An episode whose file is still unmatched counts as missing too.

## Mediarr was connected to Plex or Jellyfin

Mediarr up to version 0.11.0-beta.3 could take its library from Plex or Jellyfin. Newer
versions cannot. If you have switched to media folders in one of the 0.11 versions
already, there is nothing to match. Only press **Start searches**, under
**Settings → Infrastructure**, if you have not done that yet.

Otherwise you can update straight away, without switching first. Your titles stay, and
you match them to your files once. **Automatic searches are paused until you press Start
searches** after that, so nothing is downloaded again.

::: warning Make a backup before you update
The update deletes the connection to your Plex or Jellyfin server from Mediarr, with its
address and credentials. Only a [backup](/operations/backups) from before the update
brings you back to the older version.
:::

### 1. Mount and add your folders

1. [Update Mediarr](/operations/upgrades#upgrading), and your `compose.yml` with it.
2. [Mount the folders](/operations/deployment#media-download-paths) that Plex or Jellyfin
   reads into the Mediarr server. They may have another path there.
3. Add them under **Settings → Infrastructure → Media folders**, one or more for each
   media type, and wait until they have been scanned.

### 2. Check

Press **Check my library** at the top of that page. This changes nothing. It shows how
many of your files were found for each media type, which titles have none, and where your
files were before. You can repeat it as often as you like.

| What the check says | What to do |
|---|---|
| Nothing from a folder was found | It is probably not mounted, or not added as a media folder. If its files are gone for good, go on. |
| None of your files were found | The folder is probably not mounted, or it is another one than before. Compare it with the path that the check shows. Only if the files are gone for good, go on [without them](#_3-match). |
| There is no media folder for a media type | Add one. If you do not want this type in Mediarr any more, go on: its titles then have no file, and Mediarr does not search for them. |
| A folder hasn't been scanned completely, or is still being scanned | Wait, or press **Scan now** next to it, and check again. |
| Some folders couldn't be opened | Check that the user with the UID 1000 can open them, scan again, and check again. |

Mediarr finds your files under their new paths as long as the folders and names inside the
media folder are the same as before. Renamed files are found again when their names still
say clearly what they are.

### 3. Match

Press **Match my library**. This cannot be undone without a backup. Your titles keep
their matches, monitoring, quality profiles, requests and history.

When none of the files of a media type were found, the button is called **Go on without
these files** instead. Use it only if they are gone for good: once you start the searches,
Mediarr downloads the monitored titles among them again.

### 4. Look at the result, then start the searches

Go through the titles without a file. If some of their files do exist, look for them under
**Settings → Unmatched files**, or check whether a folder is missing.

Then press **Start searches**. From then on, Mediarr looks for every monitored title that
has no file.

## Running both

Plex or Jellyfin and Mediarr can use the same folders at the same time. They know nothing
of each other:

- **An `.ignore` file** counts for Jellyfin too. A folder that you hide from Mediarr with an
  empty one also disappears from Jellyfin.
- **New files** are found by each of them on its own. Mediarr does not tell Plex or Jellyfin
  about a download that it imported, so let them watch the folders or scan on a schedule.
- **Deleting a file** in Plex or Jellyfin makes its title missing in Mediarr. While the
  title is monitored, Mediarr looks for it again. Switch off **Monitored** in its
  **Manage** tab first.
- **What you watch** in one of them is not marked as played in the other.

When you no longer need Plex or Jellyfin, remove the program and its own data, not your
media folders.
