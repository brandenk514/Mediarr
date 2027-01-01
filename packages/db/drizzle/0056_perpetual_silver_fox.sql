ALTER TABLE "book_editions" DROP CONSTRAINT "book_editions_media_item_id_media_items_id_fk";
--> statement-breakpoint
ALTER TABLE "movies" DROP CONSTRAINT "movies_media_item_id_media_items_id_fk";
--> statement-breakpoint
ALTER TABLE "music_albums" DROP CONSTRAINT "music_albums_media_item_id_media_items_id_fk";
--> statement-breakpoint
ALTER TABLE "music_artists" DROP CONSTRAINT "music_artists_media_item_id_media_items_id_fk";
--> statement-breakpoint
ALTER TABLE "music_tracks" DROP CONSTRAINT "music_tracks_media_item_id_media_items_id_fk";
--> statement-breakpoint
ALTER TABLE "tv_episodes" DROP CONSTRAINT "tv_episodes_media_item_id_media_items_id_fk";
--> statement-breakpoint
DROP INDEX "book_editions_media_item_id_index";--> statement-breakpoint
DROP INDEX "movies_media_item_id_index";--> statement-breakpoint
DROP INDEX "music_albums_media_item_id_index";--> statement-breakpoint
DROP INDEX "music_artists_media_item_id_index";--> statement-breakpoint
DROP INDEX "music_tracks_media_item_id_index";--> statement-breakpoint
DROP INDEX "tv_episodes_media_item_id_index";--> statement-breakpoint
DROP INDEX "tv_episodes_unlinked_file_index";--> statement-breakpoint
CREATE INDEX "tv_episodes_unlinked_file_index" ON "tv_episodes" USING btree ("season_id") WHERE "tv_episodes"."added_at" is null and "tv_episodes"."file_path" is not null;--> statement-breakpoint
ALTER TABLE "book_editions" DROP COLUMN "media_item_id";--> statement-breakpoint
ALTER TABLE "download_grabs" DROP COLUMN "imported_at";--> statement-breakpoint
ALTER TABLE "download_imports" DROP COLUMN "scan_pending";--> statement-breakpoint
ALTER TABLE "movies" DROP COLUMN "media_item_id";--> statement-breakpoint
ALTER TABLE "music_albums" DROP COLUMN "media_item_id";--> statement-breakpoint
ALTER TABLE "music_artists" DROP COLUMN "media_item_id";--> statement-breakpoint
ALTER TABLE "music_tracks" DROP COLUMN "media_item_id";--> statement-breakpoint
ALTER TABLE "tv_episodes" DROP COLUMN "media_item_id";