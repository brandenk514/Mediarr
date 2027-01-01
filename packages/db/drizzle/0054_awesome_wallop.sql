CREATE TABLE "library_old_files" (
	"module" text NOT NULL,
	"row_id" uuid NOT NULL,
	"path" text,
	"library_id" uuid,
	"library_folders" text,
	CONSTRAINT "library_old_files_module_row_id_pk" PRIMARY KEY("module","row_id")
);
