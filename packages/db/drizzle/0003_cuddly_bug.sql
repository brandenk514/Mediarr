CREATE TYPE "public"."root_folder_module" AS ENUM('tv', 'movies', 'music', 'books');--> statement-breakpoint
CREATE TABLE "root_folders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"module_id" "root_folder_module" NOT NULL,
	"path" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "root_folders_path_unique" UNIQUE("path")
);
