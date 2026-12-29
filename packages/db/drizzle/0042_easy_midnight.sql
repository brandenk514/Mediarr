CREATE TABLE "title_not_interested" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"series_id" uuid,
	"movie_id" uuid,
	"album_id" uuid,
	"book_id" uuid,
	"marked_at" timestamp with time zone NOT NULL,
	CONSTRAINT "title_not_interested_series_id_user_id_unique" UNIQUE("series_id","user_id"),
	CONSTRAINT "title_not_interested_movie_id_user_id_unique" UNIQUE("movie_id","user_id"),
	CONSTRAINT "title_not_interested_album_id_user_id_unique" UNIQUE("album_id","user_id"),
	CONSTRAINT "title_not_interested_book_id_user_id_unique" UNIQUE("book_id","user_id"),
	CONSTRAINT "title_not_interested_one_title" CHECK (num_nonnulls("title_not_interested"."series_id", "title_not_interested"."movie_id", "title_not_interested"."album_id", "title_not_interested"."book_id") = 1)
);
--> statement-breakpoint
CREATE TABLE "title_progress" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"episode_id" uuid,
	"movie_id" uuid,
	"album_id" uuid,
	"book_id" uuid,
	"position_ms" integer,
	"duration_ms" integer,
	"place" text,
	"fraction" real,
	"played_at" timestamp with time zone,
	"recorded_at" timestamp with time zone NOT NULL,
	CONSTRAINT "title_progress_episode_id_user_id_unique" UNIQUE("episode_id","user_id"),
	CONSTRAINT "title_progress_movie_id_user_id_unique" UNIQUE("movie_id","user_id"),
	CONSTRAINT "title_progress_album_id_user_id_unique" UNIQUE("album_id","user_id"),
	CONSTRAINT "title_progress_book_id_user_id_unique" UNIQUE("book_id","user_id"),
	CONSTRAINT "title_progress_one_title" CHECK (num_nonnulls("title_progress"."episode_id", "title_progress"."movie_id", "title_progress"."album_id", "title_progress"."book_id") = 1)
);
--> statement-breakpoint
ALTER TABLE "title_not_interested" ADD CONSTRAINT "title_not_interested_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "title_not_interested" ADD CONSTRAINT "title_not_interested_series_id_tv_series_id_fk" FOREIGN KEY ("series_id") REFERENCES "public"."tv_series"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "title_not_interested" ADD CONSTRAINT "title_not_interested_movie_id_movies_id_fk" FOREIGN KEY ("movie_id") REFERENCES "public"."movies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "title_not_interested" ADD CONSTRAINT "title_not_interested_album_id_music_albums_id_fk" FOREIGN KEY ("album_id") REFERENCES "public"."music_albums"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "title_not_interested" ADD CONSTRAINT "title_not_interested_book_id_book_books_id_fk" FOREIGN KEY ("book_id") REFERENCES "public"."book_books"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "title_progress" ADD CONSTRAINT "title_progress_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "title_progress" ADD CONSTRAINT "title_progress_episode_id_tv_episodes_id_fk" FOREIGN KEY ("episode_id") REFERENCES "public"."tv_episodes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "title_progress" ADD CONSTRAINT "title_progress_movie_id_movies_id_fk" FOREIGN KEY ("movie_id") REFERENCES "public"."movies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "title_progress" ADD CONSTRAINT "title_progress_album_id_music_albums_id_fk" FOREIGN KEY ("album_id") REFERENCES "public"."music_albums"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "title_progress" ADD CONSTRAINT "title_progress_book_id_book_books_id_fk" FOREIGN KEY ("book_id") REFERENCES "public"."book_books"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "title_not_interested_user_id_index" ON "title_not_interested" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "title_progress_user_id_index" ON "title_progress" USING btree ("user_id");