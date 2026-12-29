ALTER TABLE "book_books" ADD COLUMN "publish_date" date;--> statement-breakpoint
ALTER TABLE "book_books" ADD COLUMN "publish_precision" text;--> statement-breakpoint
ALTER TABLE "book_editions" ADD COLUMN "publish_date" date;--> statement-breakpoint
ALTER TABLE "book_editions" ADD COLUMN "publish_precision" text;--> statement-breakpoint
ALTER TABLE "music_albums" ADD COLUMN "first_release_date" date;--> statement-breakpoint
ALTER TABLE "music_albums" ADD COLUMN "first_release_precision" text;