CREATE TYPE "public"."media_request_status" AS ENUM('pending', 'approved', 'declined');--> statement-breakpoint
CREATE TABLE "media_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"module" "root_folder_module" NOT NULL,
	"provider_id" text NOT NULL,
	"title" text NOT NULL,
	"year" integer,
	"poster_url" text,
	"seasons" integer[],
	"requested_by" uuid NOT NULL,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"status" "media_request_status" DEFAULT 'pending' NOT NULL,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"added_title_id" uuid
);
--> statement-breakpoint
ALTER TABLE "media_requests" ADD CONSTRAINT "media_requests_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media_requests" ADD CONSTRAINT "media_requests_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "media_requests_module_provider_id_index" ON "media_requests" USING btree ("module","provider_id") WHERE "media_requests"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "media_requests_requested_by_index" ON "media_requests" USING btree ("requested_by");--> statement-breakpoint
CREATE INDEX "media_requests_decided_by_index" ON "media_requests" USING btree ("decided_by");--> statement-breakpoint
CREATE INDEX "media_requests_requested_at_index" ON "media_requests" USING btree ("requested_at");