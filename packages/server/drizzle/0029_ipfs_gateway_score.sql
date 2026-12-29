-- IPFS gateway scores: one row per gateway origin, saved by each collection pass so that a gateway which keeps
-- refusing stays paused across passes (`@gibs/utils` `gateway-score.ts`). New and empty; the previous release never reads it.
CREATE TABLE IF NOT EXISTS "ipfs_gateway_score" (
	"origin" text PRIMARY KEY NOT NULL,
	"refusals_in_row" integer DEFAULT 0 NOT NULL,
	"pause_ms" integer DEFAULT 0 NOT NULL,
	"paused_until" timestamp (3) with time zone,
	"reliability" double precision DEFAULT 1 NOT NULL,
	"average_ms" double precision,
	"served_count" bigint DEFAULT 0 NOT NULL,
	"refused_count" bigint DEFAULT 0 NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);
