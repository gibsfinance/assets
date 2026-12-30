CREATE TABLE IF NOT EXISTS "item_image" (
	"chain_id" integer NOT NULL,
	"contract" text NOT NULL,
	"token_number" text NOT NULL,
	"sha256" text NOT NULL,
	"byte_size" bigint NOT NULL,
	"content_type" text NOT NULL,
	"stored_at" timestamp (3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"last_requested_at" timestamp (3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"reason" text NOT NULL,
	CONSTRAINT "item_image_chain_id_contract_token_number_pk" PRIMARY KEY("chain_id","contract","token_number")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "item_pinned_contract" (
	"chain_id" integer NOT NULL,
	"contract" text NOT NULL,
	"pinned_at" timestamp (3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"owner_id" text,
	"note" text,
	CONSTRAINT "item_pinned_contract_chain_id_contract_pk" PRIMARY KEY("chain_id","contract")
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "item_image_sha256_index" ON "item_image" USING btree ("sha256");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "item_image_eviction_index" ON "item_image" USING btree ("reason","last_requested_at");