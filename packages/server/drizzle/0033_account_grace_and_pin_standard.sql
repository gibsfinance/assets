ALTER TABLE "account" ADD COLUMN "grace_started_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "item_pinned_contract" ADD COLUMN "standard" text;