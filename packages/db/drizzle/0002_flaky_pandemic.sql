CREATE TYPE "public"."media_library_sync_state" AS ENUM('idle', 'syncing', 'error');--> statement-breakpoint
CREATE TABLE "media_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"media_library_id" uuid NOT NULL,
	"external_id" text NOT NULL,
	"title" text NOT NULL,
	"sort_title" text,
	"content_type" text NOT NULL,
	"year" integer,
	"guid" text,
	"thumb_key" text,
	"added_at" timestamp with time zone,
	"updated_at" timestamp with time zone,
	"details" jsonb,
	CONSTRAINT "media_items_media_library_id_external_id_unique" UNIQUE("media_library_id","external_id")
);
--> statement-breakpoint
CREATE TABLE "media_libraries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"media_server_id" uuid NOT NULL,
	"external_id" text NOT NULL,
	"content_type" text NOT NULL,
	"module_id" text,
	"name" text NOT NULL,
	"path" text,
	"sync_state" "media_library_sync_state" DEFAULT 'idle' NOT NULL,
	"last_sync_at" timestamp with time zone,
	"last_error" text,
	"item_count" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "media_libraries_media_server_id_external_id_unique" UNIQUE("media_server_id","external_id")
);
--> statement-breakpoint
ALTER TABLE "media_items" ADD CONSTRAINT "media_items_media_library_id_media_libraries_id_fk" FOREIGN KEY ("media_library_id") REFERENCES "public"."media_libraries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media_libraries" ADD CONSTRAINT "media_libraries_media_server_id_media_servers_id_fk" FOREIGN KEY ("media_server_id") REFERENCES "public"."media_servers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "media_items_media_library_id_updated_at_index" ON "media_items" USING btree ("media_library_id","updated_at");