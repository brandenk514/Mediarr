CREATE TABLE "watchlist_titles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"module" "root_folder_module" NOT NULL,
	"provider_id" text NOT NULL,
	"title" text NOT NULL,
	"year" integer,
	"release_date" date,
	"poster_url" text,
	"backdrop_path" text,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "watchlist_titles_user_id_module_provider_id_unique" UNIQUE("user_id","module","provider_id")
);
--> statement-breakpoint
ALTER TABLE "watchlist_titles" ADD CONSTRAINT "watchlist_titles_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;