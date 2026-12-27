CREATE TYPE "public"."library_file_state" AS ENUM('new', 'identified', 'unidentified', 'ignored');--> statement-breakpoint
CREATE TYPE "public"."library_scan_status" AS ENUM('running', 'completed', 'stopped');--> statement-breakpoint
CREATE TABLE "library_files" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"root_folder_id" uuid NOT NULL,
	"module" "root_folder_module" NOT NULL,
	"path" text COLLATE "C" NOT NULL,
	"size" bigint NOT NULL,
	"modified_at" timestamp with time zone NOT NULL,
	"inode" text NOT NULL,
	"device" text NOT NULL,
	"state" "library_file_state" DEFAULT 'new' NOT NULL,
	"reason" text,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"missing_since" timestamp with time zone,
	"gone_at" timestamp with time zone,
	CONSTRAINT "library_files_root_folder_id_path_unique" UNIQUE("root_folder_id","path")
);
--> statement-breakpoint
CREATE TABLE "library_scans" (
	"root_folder_id" uuid PRIMARY KEY NOT NULL,
	"status" "library_scan_status" NOT NULL,
	"reason" text,
	"started_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"files" integer DEFAULT 0 NOT NULL,
	"added" integer DEFAULT 0 NOT NULL,
	"changed" integer DEFAULT 0 NOT NULL,
	"moved" integer DEFAULT 0 NOT NULL,
	"restored" integer DEFAULT 0 NOT NULL,
	"missing" integer DEFAULT 0 NOT NULL,
	"unreadable" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
ALTER TABLE "library_files" ADD CONSTRAINT "library_files_root_folder_id_root_folders_id_fk" FOREIGN KEY ("root_folder_id") REFERENCES "public"."root_folders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "library_scans" ADD CONSTRAINT "library_scans_root_folder_id_root_folders_id_fk" FOREIGN KEY ("root_folder_id") REFERENCES "public"."root_folders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "library_files_inode_index" ON "library_files" USING btree ("inode");--> statement-breakpoint
CREATE INDEX "library_files_root_folder_id_size_index" ON "library_files" USING btree ("root_folder_id","size");--> statement-breakpoint
CREATE INDEX "library_files_module_state_index" ON "library_files" USING btree ("module","state");