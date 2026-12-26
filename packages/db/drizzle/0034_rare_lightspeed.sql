CREATE TABLE "library_stats_daily" (
	"module" text NOT NULL,
	"day" date NOT NULL,
	"titles" integer NOT NULL,
	"total_items" integer NOT NULL,
	"have_file" integer NOT NULL,
	"missing" integer NOT NULL,
	"monitored" integer NOT NULL,
	"playtime_ms" bigint NOT NULL,
	"grabbed_bytes" bigint NOT NULL,
	"grabbed_unknown_size" integer NOT NULL,
	"titles_added" integer NOT NULL,
	CONSTRAINT "library_stats_daily_module_day_unique" UNIQUE("module","day")
);
