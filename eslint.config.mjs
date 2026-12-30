import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import security from 'eslint-plugin-security';
import i18next from 'eslint-plugin-i18next';

export default tseslint.config(
  { ignores: ['**/dist/**', '**/node_modules/**', '**/drizzle/**', '.qwen/**', '**/*.sh'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  security.configs.recommended,
  {
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
      '@typescript-eslint/no-explicit-any': 'warn',
    },
  },
  // Text in the web app belongs in apps/web/src/locales/en.json (#572). Add
  // files here as they are converted, and new components from the start.
  {
    files: [
      'apps/web/src/components/ContinueRow.tsx',
      'apps/web/src/components/CreatorPage.tsx',
      'apps/web/src/components/DiscoverRow.tsx',
      'apps/web/src/components/DiscoverSubPage.tsx',
      'apps/web/src/components/DiscoverTile.tsx',
      'apps/web/src/components/GetButton.tsx',
      'apps/web/src/components/GrabHistory.tsx',
      'apps/web/src/components/LibraryHeader.tsx',
      'apps/web/src/components/LibraryTile.tsx',
      'apps/web/src/components/ListLink.tsx',
      'apps/web/src/components/ManagementControls.tsx',
      'apps/web/src/components/MediaTypeBadge.tsx',
      'apps/web/src/components/MissingEpisodes.tsx',
      'apps/web/src/components/PagedRows.tsx',
      'apps/web/src/components/Pager.tsx',
      'apps/web/src/components/PersonItem.tsx',
      'apps/web/src/components/PlayLink.tsx',
      'apps/web/src/components/player-icons.tsx',
      'apps/web/src/components/ReleaseGrid.tsx',
      'apps/web/src/components/ReleaseRows.tsx',
      'apps/web/src/components/RemoveTitle.tsx',
      'apps/web/src/components/SearchForm.tsx',
      'apps/web/src/components/SeasonList.tsx',
      'apps/web/src/components/stats-charts.tsx',
      'apps/web/src/components/TileLibrary.tsx',
      'apps/web/src/components/TitleDetails.tsx',
      'apps/web/src/components/TitleExtras.tsx',
      'apps/web/src/components/TitleLink.tsx',
      'apps/web/src/components/TitleMarks.tsx',
      'apps/web/src/components/TitlePopUp.tsx',
      'apps/web/src/components/TitleSection.tsx',
      'apps/web/src/components/TmdbMatchPanel.tsx',
      'apps/web/src/components/TmdbNotice.tsx',
      'apps/web/src/components/Toast.tsx',
      'apps/web/src/components/WantedList.tsx',
      'apps/web/src/components/WantedLists.tsx',
      'apps/web/src/pages/AlbumDetail.tsx',
      'apps/web/src/pages/AlbumManage.tsx',
      'apps/web/src/pages/AlbumTracks.tsx',
      'apps/web/src/pages/ArtistDetail.tsx',
      'apps/web/src/pages/AuthorDetail.tsx',
      'apps/web/src/pages/BookDetail.tsx',
      'apps/web/src/pages/BookEditions.tsx',
      'apps/web/src/pages/BookManage.tsx',
      'apps/web/src/pages/Books.tsx',
      'apps/web/src/pages/Calendar.tsx',
      'apps/web/src/pages/Discover.tsx',
      'apps/web/src/pages/DiscoverBrowse.tsx',
      'apps/web/src/pages/DiscoverCollection.tsx',
      'apps/web/src/pages/DiscoverCredits.tsx',
      'apps/web/src/pages/DiscoverPerson.tsx',
      'apps/web/src/pages/DiscoverTitle.tsx',
      'apps/web/src/pages/Home.tsx',
      'apps/web/src/pages/MovieDetail.tsx',
      'apps/web/src/pages/MovieManage.tsx',
      'apps/web/src/pages/Movies.tsx',
      'apps/web/src/pages/Music.tsx',
      'apps/web/src/pages/ReleaseSearchPanel.tsx',
      'apps/web/src/pages/Search.tsx',
      'apps/web/src/pages/SignIn.tsx',
      'apps/web/src/pages/Statistics.tsx',
      'apps/web/src/pages/Tv.tsx',
      'apps/web/src/pages/TvEpisodes.tsx',
      'apps/web/src/pages/TvSeriesDetail.tsx',
      'apps/web/src/pages/TvSeriesManage.tsx',
      'apps/web/src/pages/Watch.tsx',
      'apps/web/src/pages/WatchEpisodes.tsx',
      'apps/web/src/pages/settings/ActivityDownloads.tsx',
      'apps/web/src/pages/settings/ActivityImports.tsx',
      'apps/web/src/pages/settings/ActivityJobs.tsx',
      'apps/web/src/pages/settings/ActivityTab.tsx',
      'apps/web/src/pages/settings/BackupList.tsx',
      'apps/web/src/pages/settings/BackupSchedule.tsx',
      'apps/web/src/pages/settings/BackupsTab.tsx',
      'apps/web/src/pages/settings/ConversionSettings.tsx',
      'apps/web/src/pages/book-tiles.ts',
      'apps/web/src/pages/music-tiles.ts',
    ],
    // With types, the rule knows that variant="accent" is not text.
    languageOptions: { parserOptions: { projectService: true } },
    plugins: { i18next },
    rules: {
      'i18next/no-literal-string': [
        'error',
        {
          mode: 'all',
          'should-validate-template': true,
          message: 'Move this text to apps/web/src/locales/en.json and use t()',
          // Each list replaces the rule's own. Only what never reaches the
          // user belongs here; labels, titles, alt and aria-label do.
          // Punctuation, addresses within the app, and the name.
          words: { exclude: ['[0-9!-/:-@[-`{-~ ·]+', '/[a-z/]+', 'Mediarr'] },
          'object-properties': { exclude: ['[A-Z_-]+', 'module', 'queryKey', 'pageParam', 'tone'] },
          callees: { exclude: ['t', 'form.get', 'kindText', 'titleAddress', 'useFollowGets', 'useGetAllButton'] },
          'jsx-attributes': {
            exclude: ['className', 'imageClassName', 'fallbackClassName', 'type', 'key', 'id', 'to', 'name', 'module', 'queryKey', 'autoCorrect'],
          },
        },
      ],
    },
  },
  // Plain-ESM Node scripts under scripts/ (no TypeScript): declare the few
  // Node globals they use so no-undef does not flag them.
  {
    files: ['scripts/**/*.mjs'],
    languageOptions: {
      globals: {
        console: 'readonly',
        process: 'readonly',
        URL: 'readonly',
      },
    },
  },
);