CREATE TABLE "listening_sessions" (
	"id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"audiobook_id" uuid NOT NULL,
	"start_position_ms" integer NOT NULL,
	"position_ms" integer NOT NULL,
	"listened_ms" integer NOT NULL,
	"device_name" text,
	"started_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "listening_sessions_audiobook_id_user_id_id_pk" PRIMARY KEY("audiobook_id","user_id","id")
);
--> statement-breakpoint
CREATE TABLE "title_bookmarks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"audiobook_id" uuid NOT NULL,
	"position_ms" integer NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "title_bookmarks_audiobook_id_user_id_position_ms_unique" UNIQUE("audiobook_id","user_id","position_ms")
);
--> statement-breakpoint
ALTER TABLE "title_not_interested" DROP CONSTRAINT "title_not_interested_one_title";--> statement-breakpoint
ALTER TABLE "title_progress" DROP CONSTRAINT "title_progress_one_title";--> statement-breakpoint
ALTER TABLE "title_not_interested" ADD COLUMN "audiobook_id" uuid;--> statement-breakpoint
ALTER TABLE "title_progress" ADD COLUMN "audiobook_id" uuid;--> statement-breakpoint
ALTER TABLE "listening_sessions" ADD CONSTRAINT "listening_sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "listening_sessions" ADD CONSTRAINT "listening_sessions_audiobook_id_audiobooks_id_fk" FOREIGN KEY ("audiobook_id") REFERENCES "public"."audiobooks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "title_bookmarks" ADD CONSTRAINT "title_bookmarks_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "title_bookmarks" ADD CONSTRAINT "title_bookmarks_audiobook_id_audiobooks_id_fk" FOREIGN KEY ("audiobook_id") REFERENCES "public"."audiobooks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "listening_sessions_user_id_updated_at_index" ON "listening_sessions" USING btree ("user_id","updated_at");--> statement-breakpoint
CREATE INDEX "title_bookmarks_user_id_index" ON "title_bookmarks" USING btree ("user_id");--> statement-breakpoint
ALTER TABLE "title_not_interested" ADD CONSTRAINT "title_not_interested_audiobook_id_audiobooks_id_fk" FOREIGN KEY ("audiobook_id") REFERENCES "public"."audiobooks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "title_progress" ADD CONSTRAINT "title_progress_audiobook_id_audiobooks_id_fk" FOREIGN KEY ("audiobook_id") REFERENCES "public"."audiobooks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "title_not_interested" ADD CONSTRAINT "title_not_interested_audiobook_id_user_id_unique" UNIQUE("audiobook_id","user_id");--> statement-breakpoint
ALTER TABLE "title_progress" ADD CONSTRAINT "title_progress_audiobook_id_user_id_unique" UNIQUE("audiobook_id","user_id");--> statement-breakpoint
ALTER TABLE "title_not_interested" ADD CONSTRAINT "title_not_interested_one_title" CHECK (num_nonnulls("title_not_interested"."series_id", "title_not_interested"."movie_id", "title_not_interested"."album_id", "title_not_interested"."book_id", "title_not_interested"."audiobook_id") = 1);--> statement-breakpoint
ALTER TABLE "title_progress" ADD CONSTRAINT "title_progress_one_title" CHECK (num_nonnulls("title_progress"."episode_id", "title_progress"."movie_id", "title_progress"."album_id", "title_progress"."book_id", "title_progress"."audiobook_id") = 1);