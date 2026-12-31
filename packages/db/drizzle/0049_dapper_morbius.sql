CREATE TYPE "public"."audiobook_file_role" AS ENUM('audio', 'ebook', 'cover', 'metadata', 'other');--> statement-breakpoint
ALTER TYPE "public"."root_folder_module" ADD VALUE 'audiobooks';--> statement-breakpoint
CREATE TABLE "audiobook_authors" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"sort_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "audiobook_book_authors" (
	"book_id" uuid NOT NULL,
	"author_id" uuid NOT NULL,
	CONSTRAINT "audiobook_book_authors_book_id_author_id_pk" PRIMARY KEY("book_id","author_id")
);
--> statement-breakpoint
CREATE TABLE "audiobook_book_narrators" (
	"book_id" uuid NOT NULL,
	"narrator_id" uuid NOT NULL,
	CONSTRAINT "audiobook_book_narrators_book_id_narrator_id_pk" PRIMARY KEY("book_id","narrator_id")
);
--> statement-breakpoint
CREATE TABLE "audiobook_book_series" (
	"book_id" uuid NOT NULL,
	"series_id" uuid NOT NULL,
	"sequence" text,
	CONSTRAINT "audiobook_book_series_book_id_series_id_pk" PRIMARY KEY("book_id","series_id")
);
--> statement-breakpoint
CREATE TABLE "audiobook_chapters" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"book_id" uuid NOT NULL,
	"chapter_order" integer NOT NULL,
	"start_ms" integer NOT NULL,
	"end_ms" integer NOT NULL,
	"title" text,
	"source" text,
	CONSTRAINT "audiobook_chapters_book_id_chapter_order_unique" UNIQUE("book_id","chapter_order")
);
--> statement-breakpoint
CREATE TABLE "audiobook_files" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"book_id" uuid NOT NULL,
	"library_file_id" uuid NOT NULL,
	"role" "audiobook_file_role" NOT NULL,
	"disc_number" integer,
	"track_number" integer,
	"play_order" integer,
	CONSTRAINT "audiobook_files_library_file_id_unique" UNIQUE("library_file_id")
);
--> statement-breakpoint
CREATE TABLE "audiobook_narrators" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"sort_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "audiobook_series" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"sort_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "audiobooks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"title" text NOT NULL,
	"subtitle" text,
	"description" text,
	"publisher" text,
	"publish_date" date,
	"publish_precision" text,
	"language" text,
	"asin" text,
	"isbn" text,
	"explicit" boolean DEFAULT false NOT NULL,
	"abridged" boolean DEFAULT false NOT NULL,
	"genres" text[] DEFAULT '{}' NOT NULL,
	"tags" text[] DEFAULT '{}' NOT NULL,
	"duration_ms" integer,
	"path" text,
	"monitored" boolean DEFAULT true NOT NULL,
	"missing_since" timestamp with time zone,
	"locked_fields" text[] DEFAULT '{}' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "audiobooks_asin_unique" UNIQUE("asin")
);
--> statement-breakpoint
ALTER TABLE "audiobook_book_authors" ADD CONSTRAINT "audiobook_book_authors_book_id_audiobooks_id_fk" FOREIGN KEY ("book_id") REFERENCES "public"."audiobooks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audiobook_book_authors" ADD CONSTRAINT "audiobook_book_authors_author_id_audiobook_authors_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."audiobook_authors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audiobook_book_narrators" ADD CONSTRAINT "audiobook_book_narrators_book_id_audiobooks_id_fk" FOREIGN KEY ("book_id") REFERENCES "public"."audiobooks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audiobook_book_narrators" ADD CONSTRAINT "audiobook_book_narrators_narrator_id_audiobook_narrators_id_fk" FOREIGN KEY ("narrator_id") REFERENCES "public"."audiobook_narrators"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audiobook_book_series" ADD CONSTRAINT "audiobook_book_series_book_id_audiobooks_id_fk" FOREIGN KEY ("book_id") REFERENCES "public"."audiobooks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audiobook_book_series" ADD CONSTRAINT "audiobook_book_series_series_id_audiobook_series_id_fk" FOREIGN KEY ("series_id") REFERENCES "public"."audiobook_series"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audiobook_chapters" ADD CONSTRAINT "audiobook_chapters_book_id_audiobooks_id_fk" FOREIGN KEY ("book_id") REFERENCES "public"."audiobooks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audiobook_files" ADD CONSTRAINT "audiobook_files_book_id_audiobooks_id_fk" FOREIGN KEY ("book_id") REFERENCES "public"."audiobooks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audiobook_files" ADD CONSTRAINT "audiobook_files_library_file_id_library_files_id_fk" FOREIGN KEY ("library_file_id") REFERENCES "public"."library_files"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "audiobook_book_authors_author_id_index" ON "audiobook_book_authors" USING btree ("author_id");--> statement-breakpoint
CREATE INDEX "audiobook_book_narrators_narrator_id_index" ON "audiobook_book_narrators" USING btree ("narrator_id");--> statement-breakpoint
CREATE INDEX "audiobook_book_series_series_id_index" ON "audiobook_book_series" USING btree ("series_id");--> statement-breakpoint
CREATE INDEX "audiobook_files_book_id_index" ON "audiobook_files" USING btree ("book_id");