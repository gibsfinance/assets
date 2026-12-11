-- One row per collection pass, written when the pass ends, so `GET /stats/collection` can report a
-- failed or overdue pass without container logs. New and empty; the previous release never reads it.
CREATE TABLE IF NOT EXISTS "collect_pass" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "collect_pass_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"started_at" timestamp (3) with time zone NOT NULL,
	"ended_at" timestamp (3) with time zone NOT NULL,
	"interval_seconds" integer,
	"failed_providers" text[] DEFAULT '{}' NOT NULL,
	"crashed" boolean DEFAULT false NOT NULL,
	"ipfs" jsonb NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "collect_pass_ended_at_index" ON "collect_pass" USING btree ("ended_at");
