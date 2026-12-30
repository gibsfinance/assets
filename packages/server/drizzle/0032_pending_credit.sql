CREATE TABLE "pending_credit" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "pending_credit_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"chain" text NOT NULL,
	"asset" text NOT NULL,
	"payer" text NOT NULL,
	"nonce" text NOT NULL,
	"wallet_address" text NOT NULL,
	"amount_micro_dollars" bigint NOT NULL,
	"status" text NOT NULL,
	"transaction_hash" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pending_credit_authorization_key" UNIQUE("chain","asset","payer","nonce")
);
--> statement-breakpoint
ALTER TABLE "pending_credit" ADD CONSTRAINT "pending_credit_wallet_address_account_wallet_address_fk" FOREIGN KEY ("wallet_address") REFERENCES "public"."account"("wallet_address") ON DELETE no action ON UPDATE no action;