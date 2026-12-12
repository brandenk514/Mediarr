CREATE TABLE "tv_quality_profiles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"qualities" jsonb NOT NULL,
	"upgrade_allowed" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tv_quality_profiles_name_unique" UNIQUE("name")
);
--> statement-breakpoint
ALTER TABLE "tv_series" ADD COLUMN "quality_profile_id" uuid;--> statement-breakpoint
ALTER TABLE "tv_series" ADD CONSTRAINT "tv_series_quality_profile_id_tv_quality_profiles_id_fk" FOREIGN KEY ("quality_profile_id") REFERENCES "public"."tv_quality_profiles"("id") ON DELETE set null ON UPDATE no action;