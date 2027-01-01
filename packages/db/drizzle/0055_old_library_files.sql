-- The next migration drops what a Plex or Jellyfin library was made of (issue
-- #648). This one keeps what is needed to match such a library to the media
-- folders afterwards, for an install that had not switched yet.

-- It had switched: what is left is to look at the result, or nothing.
INSERT INTO "settings" ("key", "value")
SELECT 'library.match', jsonb_build_object(
  'step', CASE WHEN "value"->>'searchesPaused' = 'true' THEN 'review' ELSE 'done' END,
  'matchedAt', "value"->'switchedAt'
)
FROM "settings"
WHERE "key" = 'library.source' AND "value"->>'source' = 'folders' AND "value"->>'switchedAt' IS NOT NULL
ON CONFLICT DO NOTHING;--> statement-breakpoint

-- It had not: the setting says so, or there is none yet and the library has
-- files that are in none of the media folders.
INSERT INTO "settings" ("key", "value")
SELECT 'library.match', '{"step": "match", "matchedAt": null}'::jsonb
WHERE EXISTS (SELECT 1 FROM "settings" WHERE "key" = 'library.source' AND "value"->>'source' = 'media_server')
  OR (
    NOT EXISTS (SELECT 1 FROM "settings" WHERE "key" = 'library.source')
    AND (
      EXISTS (SELECT 1 FROM "media_servers")
      OR EXISTS (SELECT 1 FROM "media_items")
      OR EXISTS (
        SELECT 1 FROM (
          SELECT "file_path" FROM "movies" WHERE "library_file_id" IS NULL
          UNION ALL SELECT "file_path" FROM "tv_episodes" WHERE "library_file_id" IS NULL
          UNION ALL SELECT "file_path" FROM "music_tracks" WHERE "library_file_id" IS NULL
          UNION ALL SELECT "file_path" FROM "book_editions" WHERE "library_file_id" IS NULL
        ) "old"
        WHERE "old"."file_path" IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM "root_folders" "rf" WHERE starts_with("old"."file_path", "rf"."path" || '/'))
      )
    )
  )
ON CONFLICT DO NOTHING;--> statement-breakpoint

INSERT INTO "library_old_files" ("module", "row_id", "path", "library_id", "library_folders")
SELECT "old"."module", "old"."id",
  coalesce("mi"."details"->>'filePath', CASE WHEN "old"."library_file_id" IS NULL THEN "old"."file_path" END),
  "ml"."id", "ml"."path"
FROM (
  SELECT 'movies' AS "module", "id", "media_item_id", "file_path", "library_file_id" FROM "movies"
  UNION ALL SELECT 'tv', "id", "media_item_id", "file_path", "library_file_id" FROM "tv_episodes"
  UNION ALL SELECT 'music', "id", "media_item_id", "file_path", "library_file_id" FROM "music_tracks"
  UNION ALL SELECT 'books', "id", "media_item_id", "file_path", "library_file_id" FROM "book_editions"
) "old"
LEFT JOIN "media_items" "mi" ON "mi"."id" = "old"."media_item_id"
LEFT JOIN "media_libraries" "ml" ON "ml"."id" = "mi"."media_library_id"
WHERE ("old"."media_item_id" IS NOT NULL OR ("old"."file_path" IS NOT NULL AND "old"."library_file_id" IS NULL))
  AND EXISTS (SELECT 1 FROM "settings" WHERE "key" = 'library.match' AND "value"->>'step' = 'match');--> statement-breakpoint

-- Nothing was looked for of an album that the server had, whatever its tracks
-- say. Those without a file belong here, and the album itself without tracks.
INSERT INTO "library_old_files" ("module", "row_id")
SELECT 'music', coalesce("t"."id", "a"."id")
FROM "music_albums" "a"
LEFT JOIN "music_tracks" "t" ON "t"."album_id" = "a"."id"
WHERE "a"."media_item_id" IS NOT NULL AND "t"."media_item_id" IS NULL
  AND "t"."file_path" IS NULL AND "t"."library_file_id" IS NULL
  AND EXISTS (SELECT 1 FROM "settings" WHERE "key" = 'library.match' AND "value"->>'step' = 'match')
ON CONFLICT DO NOTHING;--> statement-breakpoint

-- A media server without titles leaves nothing to match.
DELETE FROM "settings"
WHERE "key" = 'library.match' AND "value"->>'step' = 'match'
  AND NOT EXISTS (SELECT 1 FROM "library_old_files");--> statement-breakpoint

-- Its titles keep counting as there until they are matched.
UPDATE "movies" "t" SET "file_path" = "o"."path" FROM "library_old_files" "o"
WHERE "o"."module" = 'movies' AND "o"."row_id" = "t"."id" AND "o"."path" IS NOT NULL
  AND "t"."file_path" IS NULL AND "t"."library_file_id" IS NULL;--> statement-breakpoint
UPDATE "tv_episodes" "t" SET "file_path" = "o"."path" FROM "library_old_files" "o"
WHERE "o"."module" = 'tv' AND "o"."row_id" = "t"."id" AND "o"."path" IS NOT NULL
  AND "t"."file_path" IS NULL AND "t"."library_file_id" IS NULL;--> statement-breakpoint
UPDATE "music_tracks" "t" SET "file_path" = "o"."path" FROM "library_old_files" "o"
WHERE "o"."module" = 'music' AND "o"."row_id" = "t"."id" AND "o"."path" IS NOT NULL
  AND "t"."file_path" IS NULL AND "t"."library_file_id" IS NULL;--> statement-breakpoint
UPDATE "book_editions" "t" SET "file_path" = "o"."path" FROM "library_old_files" "o"
WHERE "o"."module" = 'books' AND "o"."row_id" = "t"."id" AND "o"."path" IS NOT NULL
  AND "t"."file_path" IS NULL AND "t"."library_file_id" IS NULL;--> statement-breakpoint

-- For the result that nobody has looked at yet.
INSERT INTO "library_old_files" ("module", "row_id")
SELECT CASE "table_name" WHEN 'tv_episodes' THEN 'tv' WHEN 'book_editions' THEN 'books'
  WHEN 'movies' THEN 'movies' ELSE 'music' END, "row_id"
FROM "library_switch_rows"
WHERE "table_name" IN ('movies', 'tv_episodes', 'music_tracks', 'music_albums', 'book_editions')
  AND "row_id" IS NOT NULL
  AND EXISTS (SELECT 1 FROM "settings" WHERE "key" = 'library.match' AND "value"->>'step' = 'review')
ON CONFLICT DO NOTHING;--> statement-breakpoint

DELETE FROM "settings" WHERE "key" IN ('library.source', 'tv.filename-series-attribution');
