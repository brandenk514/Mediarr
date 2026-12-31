ALTER TABLE "audiobooks" DROP CONSTRAINT "audiobooks_asin_unique";--> statement-breakpoint
ALTER TABLE "audiobook_book_authors" ADD COLUMN "position" integer;--> statement-breakpoint
ALTER TABLE "audiobook_book_narrators" ADD COLUMN "position" integer;--> statement-breakpoint
CREATE INDEX "audiobooks_asin_index" ON "audiobooks" USING btree ("asin");