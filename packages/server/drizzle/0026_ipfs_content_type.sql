-- IPFS publishing, phase 2. `content_type` is the media type `/ipfs/:cid` sends a published object
-- as. It is null for the rows written before images were published, and those rows keep the type
-- their kind implies. Nullable and added with a guard, so the previous release is unaffected.
ALTER TABLE "ipfs_published" ADD COLUMN IF NOT EXISTS "content_type" text;
