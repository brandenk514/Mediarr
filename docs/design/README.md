# Web redesign reference

Screenshots of the approved design for the web interface, 1440 px wide. They
show how each page should look when its slice of the redesign
([#581](https://github.com/brandenk514/Mediarr/issues/581)) is done, not how the
app looks today. The site build leaves this folder out.

The titles shown are in the public domain or made up, and the artwork is
original. Cast lists name the people who made those old films and series. User
names, numbers and dates are made up.

Where a screenshot and an issue disagree, the issue wins: it was written later.
Loading, empty and most error states are not drawn.

## Colors and font

The colors are Tailwind theme tokens in
[`apps/web/src/index.css`](../../apps/web/src/index.css), which says what each
one is for. Three rules are easy to miss:

- **Yellow is for the main action**, with dark text on it (`bg-accent text-on-accent`).
- **White is for Play, Resume, Listen and Read** (`bg-play text-on-play`).
- **`line-control` is not in the screenshots.** The fields there are told apart
  only by a slightly lighter background, which is too faint for WCAG AA. Give a
  text field or an unselected switch an edge in this color.

The font is Inter, served by Mediarr itself.

## Logo

[`apps/web/src/assets/logo/`](../../apps/web/src/assets/logo/) has the logo and
the mark alone, each for dark and for light backgrounds. The browser-tab icon is
one meteor instead of four, because four symbols blur at 16 px.

## Main pages

| Screen | What it shows | Issue |
|---|---|---|
| [home](home.webp) | One featured title, then rows that scroll sideways, starting with what to pick up again | [#587](https://github.com/brandenk514/Mediarr/issues/587), [#607](https://github.com/brandenk514/Mediarr/issues/607), [#614](https://github.com/brandenk514/Mediarr/issues/614), [#667](https://github.com/brandenk514/Mediarr/issues/667) |
| [home-first-run](home-first-run.webp) | Home before the first media folder is added | [#645](https://github.com/brandenk514/Mediarr/issues/645) |
| [search](search.webp) | One search for everything, in the library and not | [#588](https://github.com/brandenk514/Mediarr/issues/588) |
| [requests](requests.webp) | Requests to approve, on the way and ready | [#344](https://github.com/brandenk514/Mediarr/issues/344) |
| [calendar](calendar.webp) | Four weeks for all media types, the chosen day, and missing episodes | [#597](https://github.com/brandenk514/Mediarr/issues/597) |
| [statistics](statistics.webp) | Library statistics on a page of their own | [#264](https://github.com/brandenk514/Mediarr/issues/264) |
| [downloads](downloads.webp) | What is downloaded to this device, with its settings | [#670](https://github.com/brandenk514/Mediarr/issues/670), [#668](https://github.com/brandenk514/Mediarr/issues/668) |
| [downloads-offline](downloads-offline.webp) | The same page without a connection | [#670](https://github.com/brandenk514/Mediarr/issues/670), [#668](https://github.com/brandenk514/Mediarr/issues/668) |
| [sign-in](sign-in.webp) | Sign-in over the featured artwork | [#585](https://github.com/brandenk514/Mediarr/issues/585) |
| [not-found](not-found.webp) | The page for an address that does not exist | [#585](https://github.com/brandenk514/Mediarr/issues/585) |

## Discover

| Screen | What it shows | Issue |
|---|---|---|
| [discover](discover.webp) | Rows of titles to request, and genres to browse | [#518](https://github.com/brandenk514/Mediarr/issues/518), [#342](https://github.com/brandenk514/Mediarr/issues/342), [#525](https://github.com/brandenk514/Mediarr/issues/525) |
| [discover-browse](discover-browse.webp) | All titles of one kind, with filters and sorting | [#523](https://github.com/brandenk514/Mediarr/issues/523) |
| [discover-movie](discover-movie.webp) | Title pop-up of a movie that is not in the library | [#342](https://github.com/brandenk514/Mediarr/issues/342) |
| [discover-series](discover-series.webp) | Title pop-up of a series, with seasons to choose | [#342](https://github.com/brandenk514/Mediarr/issues/342), [#524](https://github.com/brandenk514/Mediarr/issues/524) |
| [discover-person](discover-person.webp) | A person and their titles | [#524](https://github.com/brandenk514/Mediarr/issues/524) |
| [discover-collection](discover-collection.webp) | A collection, with the movies to request | [#524](https://github.com/brandenk514/Mediarr/issues/524) |
| [watchlist](watchlist.webp) | Titles a user wants to remember | [#533](https://github.com/brandenk514/Mediarr/issues/533) |
| [problem-reports](problem-reports.webp) | Problems that users reported with a title | [#535](https://github.com/brandenk514/Mediarr/issues/535) |

## TV and movies

| Screen | What it shows | Issue |
|---|---|---|
| [tv](tv.webp) | Series library | [#593](https://github.com/brandenk514/Mediarr/issues/593) |
| [tv-wanted](tv-wanted.webp) | Missing episodes, better versions and missing subtitles | [#593](https://github.com/brandenk514/Mediarr/issues/593), [#475](https://github.com/brandenk514/Mediarr/issues/475) |
| [series-episodes](series-episodes.webp) | Title pop-up of a series, Episodes tab | [#590](https://github.com/brandenk514/Mediarr/issues/590), [#614](https://github.com/brandenk514/Mediarr/issues/614), [#670](https://github.com/brandenk514/Mediarr/issues/670) |
| [series-subtitles](series-subtitles.webp) | Title pop-up of a series, Subtitles tab | [#474](https://github.com/brandenk514/Mediarr/issues/474) |
| [series-manage](series-manage.webp) | Title pop-up of a series, Manage tab for admins, with its files | [#592](https://github.com/brandenk514/Mediarr/issues/592), [#645](https://github.com/brandenk514/Mediarr/issues/645) |
| [movies](movies.webp) | Movie library, with titles to request below it | [#593](https://github.com/brandenk514/Mediarr/issues/593) |
| [movies-wanted](movies-wanted.webp) | Missing movies, better versions and missing subtitles | [#593](https://github.com/brandenk514/Mediarr/issues/593), [#475](https://github.com/brandenk514/Mediarr/issues/475) |
| [movie-subtitles](movie-subtitles.webp) | Title pop-up of a movie, Subtitles tab, while choosing one | [#474](https://github.com/brandenk514/Mediarr/issues/474) |
| [movie-manage](movie-manage.webp) | Title pop-up of a movie, Manage tab, while replacing the match | [#592](https://github.com/brandenk514/Mediarr/issues/592), [#645](https://github.com/brandenk514/Mediarr/issues/645) |

## Music and books

| Screen | What it shows | Issue |
|---|---|---|
| [music](music.webp) | Artists | [#594](https://github.com/brandenk514/Mediarr/issues/594) |
| [artist](artist.webp) | Artist page: albums, details and release search | [#594](https://github.com/brandenk514/Mediarr/issues/594) |
| [album](album.webp) | Title pop-up of an album | [#591](https://github.com/brandenk514/Mediarr/issues/591) |
| [books](books.webp) | Authors | [#594](https://github.com/brandenk514/Mediarr/issues/594) |
| [author](author.webp) | Author page: books, details and release search | [#594](https://github.com/brandenk514/Mediarr/issues/594) |
| [book](book.webp) | Title pop-up of a book | [#591](https://github.com/brandenk514/Mediarr/issues/591) |

## Audiobooks and podcasts

| Screen | What it shows | Issue |
|---|---|---|
| [audiobooks](audiobooks.webp) | Audiobook library, with titles to request below it. Its Wanted view is not drawn | [#413](https://github.com/brandenk514/Mediarr/issues/413), [#416](https://github.com/brandenk514/Mediarr/issues/416) |
| [audiobook-series](audiobook-series.webp) | The audiobooks of one series, in order | [#413](https://github.com/brandenk514/Mediarr/issues/413) |
| [audiobook](audiobook.webp) | Title pop-up of an audiobook, Chapters tab | [#413](https://github.com/brandenk514/Mediarr/issues/413) |
| [audiobook-match](audiobook-match.webp) | Title pop-up of an audiobook, Manage tab, while identifying it | [#414](https://github.com/brandenk514/Mediarr/issues/414) |
| [podcasts](podcasts.webp) | Podcast library | [#458](https://github.com/brandenk514/Mediarr/issues/458) |
| [podcasts-latest](podcasts-latest.webp) | Latest episodes of all podcasts | [#458](https://github.com/brandenk514/Mediarr/issues/458) |
| [podcast](podcast.webp) | Podcast page with its episodes | [#458](https://github.com/brandenk514/Mediarr/issues/458) |
| [podcast-episode](podcast-episode.webp) | Pop-up of an episode, with its chapters | [#458](https://github.com/brandenk514/Mediarr/issues/458) |
| [podcast-add](podcast-add.webp) | Finding and adding a podcast | [#458](https://github.com/brandenk514/Mediarr/issues/458) |

## Players and reader

| Screen | What it shows | Issue |
|---|---|---|
| [player-video](player-video.webp) | Video player | [#608](https://github.com/brandenk514/Mediarr/issues/608) |
| [player-video-subtitles](player-video-subtitles.webp) | Video player with the subtitle and audio menu open | [#611](https://github.com/brandenk514/Mediarr/issues/611) |
| [player-music](player-music.webp) | Music player | [#613](https://github.com/brandenk514/Mediarr/issues/613) |
| [player-music-bar](player-music-bar.webp) | Music bar that stays while browsing | [#613](https://github.com/brandenk514/Mediarr/issues/613) |
| [player-audiobook](player-audiobook.webp) | Audiobook player with chapters and bookmarks | [#419](https://github.com/brandenk514/Mediarr/issues/419) |
| [player-podcast](player-podcast.webp) | Podcast player with the queue | [#464](https://github.com/brandenk514/Mediarr/issues/464) |
| [reader](reader.webp) | Book reader, dark | [#440](https://github.com/brandenk514/Mediarr/issues/440) |
| [reader-settings](reader-settings.webp) | Book reader with its settings open, sepia | [#440](https://github.com/brandenk514/Mediarr/issues/440) |

## Settings

| Screen | What it shows | Issue |
|---|---|---|
| [settings-general](settings-general.webp) | Modules, API tokens and system health | [#598](https://github.com/brandenk514/Mediarr/issues/598) |
| [settings-infrastructure](settings-infrastructure.webp) | Media folders, indexers, download clients and importing | [#598](https://github.com/brandenk514/Mediarr/issues/598), [#645](https://github.com/brandenk514/Mediarr/issues/645) |
| [settings-add-folder](settings-add-folder.webp) | Adding a media folder | [#645](https://github.com/brandenk514/Mediarr/issues/645) |
| [settings-unmatched](settings-unmatched.webp) | Files without a match, with one of them open | [#645](https://github.com/brandenk514/Mediarr/issues/645) |
| [settings-unmatched-several](settings-unmatched-several.webp) | Matching several files at once | [#645](https://github.com/brandenk514/Mediarr/issues/645) |
| [settings-add-indexer](settings-add-indexer.webp) | A form in a pop-up | [#598](https://github.com/brandenk514/Mediarr/issues/598) |
| [settings-activity](settings-activity.webp) | Scans, downloads, imports, podcast downloads, subtitles and library jobs | [#600](https://github.com/brandenk514/Mediarr/issues/600), [#475](https://github.com/brandenk514/Mediarr/issues/475), [#645](https://github.com/brandenk514/Mediarr/issues/645) |
| [settings-users](settings-users.webp) | Users and their roles | [#599](https://github.com/brandenk514/Mediarr/issues/599) |
| [settings-password](settings-password.webp) | Changing a password | [#599](https://github.com/brandenk514/Mediarr/issues/599) |
| [settings-discover](settings-discover.webp) | What Discover shows, its rows, and rules for requests | [#522](https://github.com/brandenk514/Mediarr/issues/522), [#525](https://github.com/brandenk514/Mediarr/issues/525) |
| [settings-tv](settings-tv.webp) | Quality profiles and file names; the other media tabs follow it | [#598](https://github.com/brandenk514/Mediarr/issues/598) |
| [settings-audiobooks](settings-audiobooks.webp) | Quality profiles, file names, scanning and matching for audiobooks | [#414](https://github.com/brandenk514/Mediarr/issues/414), [#598](https://github.com/brandenk514/Mediarr/issues/598) |
| [settings-podcasts](settings-podcasts.webp) | New episodes, downloading and finding podcasts | [#456](https://github.com/brandenk514/Mediarr/issues/456) |
| [settings-subtitles](settings-subtitles.webp) | Languages, where subtitles come from, searching and files | [#473](https://github.com/brandenk514/Mediarr/issues/473) |
