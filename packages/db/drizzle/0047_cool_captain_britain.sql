ALTER TABLE "media_requests" ADD COLUMN "creator" text;--> statement-breakpoint
ALTER TABLE "media_requests" ADD COLUMN "creator_id" text;--> statement-breakpoint
ALTER TABLE "media_requests" ADD COLUMN "added_creator_id" uuid;--> statement-breakpoint
ALTER TABLE "media_requests" ADD COLUMN "library_title_id" uuid;