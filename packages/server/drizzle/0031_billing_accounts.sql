CREATE TABLE "account" (
	"wallet_address" text PRIMARY KEY NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "account_session" (
	"token_hash" text PRIMARY KEY NOT NULL,
	"wallet_address" text NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "credit_ledger" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "credit_ledger_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"wallet_address" text NOT NULL,
	"amount_micro_dollars" bigint NOT NULL,
	"kind" text NOT NULL,
	"chain" text,
	"transaction_hash" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "credit_ledger_chain_transaction_hash_key" UNIQUE("chain","transaction_hash")
);
--> statement-breakpoint
CREATE TABLE "sign_in_nonce" (
	"nonce" text PRIMARY KEY NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "usage_daily" (
	"wallet_address" text NOT NULL,
	"day" text NOT NULL,
	"contracts_pinned" integer DEFAULT 0 NOT NULL,
	"items_stored" bigint DEFAULT 0 NOT NULL,
	"bytes_stored" bigint DEFAULT 0 NOT NULL,
	"amount_charged_micro_dollars" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "usage_daily_wallet_address_day_pk" PRIMARY KEY("wallet_address","day")
);
--> statement-breakpoint
ALTER TABLE "account_session" ADD CONSTRAINT "account_session_wallet_address_account_wallet_address_fk" FOREIGN KEY ("wallet_address") REFERENCES "public"."account"("wallet_address") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_ledger" ADD CONSTRAINT "credit_ledger_wallet_address_account_wallet_address_fk" FOREIGN KEY ("wallet_address") REFERENCES "public"."account"("wallet_address") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_daily" ADD CONSTRAINT "usage_daily_wallet_address_account_wallet_address_fk" FOREIGN KEY ("wallet_address") REFERENCES "public"."account"("wallet_address") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "account_session_wallet_address_index" ON "account_session" USING btree ("wallet_address");--> statement-breakpoint
CREATE INDEX "credit_ledger_wallet_address_index" ON "credit_ledger" USING btree ("wallet_address");--> statement-breakpoint
CREATE INDEX "sign_in_nonce_expires_at_index" ON "sign_in_nonce" USING btree ("expires_at");