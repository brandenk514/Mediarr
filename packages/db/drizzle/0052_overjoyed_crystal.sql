CREATE TABLE "library_switch_rows" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"table_name" text NOT NULL,
	"row_id" uuid,
	"before" jsonb NOT NULL,
	"after" jsonb,
	CONSTRAINT "library_switch_rows_table_name_row_id_unique" UNIQUE("table_name","row_id")
);
