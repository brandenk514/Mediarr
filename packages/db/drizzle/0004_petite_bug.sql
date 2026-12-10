CREATE TABLE "tv_episodes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"season_id" uuid NOT NULL,
	"episode_number" text NOT NULL,
	"title" text,
	"overview" text,
	"air_date" timestamp with time zone,
	"still_url" text,
	"monitored" boolean DEFAULT true NOT NULL,
	"media_item_id" uuid,
	"file_path" text,
	"quality" jsonb,
	CONSTRAINT "tv_episodes_season_id_episode_number_unique" UNIQUE("season_id","episode_number")
);
--> statement-breakpoint
CREATE TABLE "tv_seasons" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"series_id" uuid NOT NULL,
	"season_number" integer NOT NULL,
	CONSTRAINT "tv_seasons_series_id_season_number_unique" UNIQUE("series_id","season_number")
);
--> statement-breakpoint
CREATE TABLE "tv_series" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tmdb_id" integer,
	"title" text NOT NULL,
	"sort_title" text,
	"overview" text,
	"poster_url" text,
	"first_aired_at" timestamp with time zone,
	"network" text,
	"status" text,
	"monitored" boolean DEFAULT true NOT NULL,
	"path" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tv_series_tmdb_id_unique" UNIQUE("tmdb_id")
);
--> statement-breakpoint
ALTER TABLE "tv_episodes" ADD CONSTRAINT "tv_episodes_season_id_tv_seasons_id_fk" FOREIGN KEY ("season_id") REFERENCES "public"."tv_seasons"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tv_episodes" ADD CONSTRAINT "tv_episodes_media_item_id_media_items_id_fk" FOREIGN KEY ("media_item_id") REFERENCES "public"."media_items"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tv_seasons" ADD CONSTRAINT "tv_seasons_series_id_tv_series_id_fk" FOREIGN KEY ("series_id") REFERENCES "public"."tv_series"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "tv_episodes_air_date_index" ON "tv_episodes" USING btree ("air_date");--> statement-breakpoint
CREATE INDEX "tv_episodes_media_item_id_index" ON "tv_episodes" USING btree ("media_item_id");