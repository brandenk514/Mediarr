CREATE TABLE "artwork" (
	"kind" text NOT NULL,
	"title_id" uuid NOT NULL,
	"type" text NOT NULL,
	"source" text,
	"source_key" text,
	"version" text,
	"files_key" text,
	"provider_key" text,
	"provider_checked_at" timestamp with time zone,
	"provider_failed_at" timestamp with time zone,
	"checked_at" timestamp with time zone NOT NULL,
	CONSTRAINT "artwork_kind_title_id_type_pk" PRIMARY KEY("kind","title_id","type")
);
