CREATE TABLE "ereader_sends" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"ereader_id" uuid,
	"book_id" uuid,
	"edition_id" uuid,
	"ereader_name" text NOT NULL,
	"format" text NOT NULL,
	"status" text DEFAULT 'sending' NOT NULL,
	"reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ereader_users" (
	"ereader_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	CONSTRAINT "ereader_users_ereader_id_user_id_pk" PRIMARY KEY("ereader_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "ereaders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid,
	"name" text NOT NULL,
	"address" text NOT NULL,
	"everyone" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ereader_sends" ADD CONSTRAINT "ereader_sends_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ereader_sends" ADD CONSTRAINT "ereader_sends_ereader_id_ereaders_id_fk" FOREIGN KEY ("ereader_id") REFERENCES "public"."ereaders"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ereader_sends" ADD CONSTRAINT "ereader_sends_book_id_book_books_id_fk" FOREIGN KEY ("book_id") REFERENCES "public"."book_books"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ereader_sends" ADD CONSTRAINT "ereader_sends_edition_id_book_editions_id_fk" FOREIGN KEY ("edition_id") REFERENCES "public"."book_editions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ereader_users" ADD CONSTRAINT "ereader_users_ereader_id_ereaders_id_fk" FOREIGN KEY ("ereader_id") REFERENCES "public"."ereaders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ereader_users" ADD CONSTRAINT "ereader_users_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ereaders" ADD CONSTRAINT "ereaders_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ereader_sends_user_id_created_at_index" ON "ereader_sends" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "ereader_sends_ereader_id_index" ON "ereader_sends" USING btree ("ereader_id");--> statement-breakpoint
CREATE INDEX "ereader_sends_book_id_index" ON "ereader_sends" USING btree ("book_id");--> statement-breakpoint
CREATE INDEX "ereader_sends_edition_id_index" ON "ereader_sends" USING btree ("edition_id");--> statement-breakpoint
CREATE INDEX "ereader_users_user_id_index" ON "ereader_users" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "ereaders_user_id_index" ON "ereaders" USING btree ("user_id");