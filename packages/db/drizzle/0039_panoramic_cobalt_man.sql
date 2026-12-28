DROP INDEX "media_items_media_library_id_added_at_index";--> statement-breakpoint
DROP INDEX "tv_episodes_unlinked_file_index";--> statement-breakpoint
ALTER TABLE "book_editions" ADD COLUMN "added_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "book_editions" ADD COLUMN "library_file_id" uuid;--> statement-breakpoint
ALTER TABLE "movies" ADD COLUMN "added_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "movies" ADD COLUMN "library_file_id" uuid;--> statement-breakpoint
ALTER TABLE "music_albums" ADD COLUMN "added_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "music_tracks" ADD COLUMN "library_file_id" uuid;--> statement-breakpoint
ALTER TABLE "tv_episodes" ADD COLUMN "added_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "tv_episodes" ADD COLUMN "library_file_id" uuid;--> statement-breakpoint
ALTER TABLE "book_editions" ADD CONSTRAINT "book_editions_library_file_id_library_files_id_fk" FOREIGN KEY ("library_file_id") REFERENCES "public"."library_files"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "movies" ADD CONSTRAINT "movies_library_file_id_library_files_id_fk" FOREIGN KEY ("library_file_id") REFERENCES "public"."library_files"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "music_tracks" ADD CONSTRAINT "music_tracks_library_file_id_library_files_id_fk" FOREIGN KEY ("library_file_id") REFERENCES "public"."library_files"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tv_episodes" ADD CONSTRAINT "tv_episodes_library_file_id_library_files_id_fk" FOREIGN KEY ("library_file_id") REFERENCES "public"."library_files"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "book_editions_added_at_index" ON "book_editions" USING btree ("added_at" DESC NULLS LAST) WHERE "book_editions"."added_at" is not null;--> statement-breakpoint
CREATE INDEX "book_editions_library_file_id_index" ON "book_editions" USING btree ("library_file_id");--> statement-breakpoint
CREATE INDEX "movies_added_at_index" ON "movies" USING btree ("added_at" DESC NULLS LAST) WHERE "movies"."added_at" is not null;--> statement-breakpoint
CREATE INDEX "movies_library_file_id_index" ON "movies" USING btree ("library_file_id");--> statement-breakpoint
CREATE INDEX "music_albums_added_at_index" ON "music_albums" USING btree ("added_at" DESC NULLS LAST) WHERE "music_albums"."added_at" is not null;--> statement-breakpoint
CREATE INDEX "music_tracks_library_file_id_index" ON "music_tracks" USING btree ("library_file_id");--> statement-breakpoint
CREATE INDEX "tv_episodes_added_at_index" ON "tv_episodes" USING btree ("added_at" DESC NULLS LAST) WHERE "tv_episodes"."added_at" is not null;--> statement-breakpoint
CREATE INDEX "tv_episodes_library_file_id_index" ON "tv_episodes" USING btree ("library_file_id");--> statement-breakpoint
CREATE INDEX "tv_episodes_unlinked_file_index" ON "tv_episodes" USING btree ("season_id") WHERE "tv_episodes"."added_at" is null and ("tv_episodes"."file_path" is not null or "tv_episodes"."media_item_id" is not null);--> statement-breakpoint
/* Data migration (issue #638): a linked row takes its media item's add
date in one step, so stats and Home keep their order across the upgrade.
An item without a date — or a row that is not linked — leaves the column
null, which the created_at fallback covers exactly as before. These
statements sit here by hand; drizzle-kit cannot generate data
migrations. */
UPDATE "movies" SET "added_at" = "mi"."added_at" FROM "media_items" "mi" WHERE "movies"."media_item_id" = "mi"."id";--> statement-breakpoint
UPDATE "tv_episodes" SET "added_at" = "mi"."added_at" FROM "media_items" "mi" WHERE "tv_episodes"."media_item_id" = "mi"."id";--> statement-breakpoint
UPDATE "music_albums" SET "added_at" = "mi"."added_at" FROM "media_items" "mi" WHERE "music_albums"."media_item_id" = "mi"."id";--> statement-breakpoint
UPDATE "book_editions" SET "added_at" = "mi"."added_at" FROM "media_items" "mi" WHERE "book_editions"."media_item_id" = "mi"."id";