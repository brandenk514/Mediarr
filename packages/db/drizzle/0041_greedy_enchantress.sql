CREATE TABLE "movie_versions" (
	"movie_id" uuid NOT NULL,
	"library_file_id" uuid NOT NULL,
	"quality" jsonb,
	CONSTRAINT "movie_versions_movie_id_library_file_id_unique" UNIQUE("movie_id","library_file_id")
);
--> statement-breakpoint
ALTER TABLE "library_files" ADD COLUMN "candidates" jsonb;--> statement-breakpoint
ALTER TABLE "movie_versions" ADD CONSTRAINT "movie_versions_movie_id_movies_id_fk" FOREIGN KEY ("movie_id") REFERENCES "public"."movies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "movie_versions" ADD CONSTRAINT "movie_versions_library_file_id_library_files_id_fk" FOREIGN KEY ("library_file_id") REFERENCES "public"."library_files"("id") ON DELETE cascade ON UPDATE no action;