CREATE TABLE "library_file_details" (
	"file_id" uuid PRIMARY KEY NOT NULL,
	"size" bigint NOT NULL,
	"modified_at" timestamp with time zone NOT NULL,
	"inode" text NOT NULL,
	"device" text NOT NULL,
	"read_at" timestamp with time zone NOT NULL,
	"reader_version" integer NOT NULL,
	"error" text,
	"container" text,
	"duration_ms" integer,
	"bit_rate" bigint,
	"video" jsonb,
	"audio" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"subtitles" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"tags" jsonb
);
--> statement-breakpoint
ALTER TABLE "library_file_details" ADD CONSTRAINT "library_file_details_file_id_library_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."library_files"("id") ON DELETE cascade ON UPDATE no action;