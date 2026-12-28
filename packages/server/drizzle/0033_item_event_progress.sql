CREATE TABLE IF NOT EXISTS "item_event_progress" (
	"chain_id" integer PRIMARY KEY NOT NULL,
	"last_checked_block" bigint NOT NULL
);
