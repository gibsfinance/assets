-- IPFS publishing, phase 1. `ipfs_published` maps each pinned content identifier to the sha256 of
-- the bytes it names, so `/ipfs/:cid` can serve them from the image store. `list_ipfs_snapshot`
-- records which snapshot of which list was pinned, and when it was unpinned. Both are new and
-- empty, and nothing reads them until the publish command runs, so the previous release is safe.
CREATE TABLE IF NOT EXISTS "ipfs_published" (
	"cid" text PRIMARY KEY NOT NULL,
	"sha256" text NOT NULL,
	"kind" text NOT NULL,
	"byte_size" bigint NOT NULL,
	"published_at" timestamp (3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ipfs_published_sha256_index" ON "ipfs_published" USING btree ("sha256");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "list_ipfs_snapshot" (
	"list_id" text NOT NULL,
	"sha256" text NOT NULL,
	"cid" text NOT NULL,
	"published_at" timestamp (3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"unpinned_at" timestamp (3) with time zone,
	CONSTRAINT "list_ipfs_snapshot_list_sha256_unique" UNIQUE("list_id","sha256")
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "list_ipfs_snapshot_list_id_index" ON "list_ipfs_snapshot" USING btree ("list_id","published_at");
