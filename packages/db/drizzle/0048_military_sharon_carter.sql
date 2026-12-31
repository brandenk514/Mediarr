ALTER TABLE "library_files" ADD COLUMN "title_id" uuid;--> statement-breakpoint
ALTER TABLE "library_files" ADD COLUMN "choice" jsonb;--> statement-breakpoint
CREATE INDEX "library_files_title_id_index" ON "library_files" USING btree ("title_id");