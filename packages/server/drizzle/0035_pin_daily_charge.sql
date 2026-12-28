CREATE TABLE "pin_daily_charge" (
	"wallet_address" text NOT NULL,
	"chain_id" integer NOT NULL,
	"contract" text NOT NULL,
	"day" text NOT NULL,
	"amount_charged_micro_dollars" bigint NOT NULL,
	CONSTRAINT "pin_daily_charge_wallet_address_chain_id_contract_day_pk" PRIMARY KEY("wallet_address","chain_id","contract","day")
);
--> statement-breakpoint
ALTER TABLE "pin_daily_charge" ADD CONSTRAINT "pin_daily_charge_wallet_address_account_wallet_address_fk" FOREIGN KEY ("wallet_address") REFERENCES "public"."account"("wallet_address") ON DELETE no action ON UPDATE no action;