CREATE TABLE "item_follow_progress" (
	"chain_id" integer NOT NULL,
	"contract" text NOT NULL,
	"cursor" text DEFAULT '0' NOT NULL,
	CONSTRAINT "item_follow_progress_chain_id_contract_pk" PRIMARY KEY("chain_id","contract")
);
--> statement-breakpoint
ALTER TABLE "item_pinned_contract" ADD COLUMN "from_configuration" boolean DEFAULT false NOT NULL;