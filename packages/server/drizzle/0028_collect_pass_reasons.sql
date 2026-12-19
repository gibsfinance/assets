-- Why each failed provider failed, by provider key, as fixed words (never error text). Older rows read as
-- empty. The default also lets the previous release keep inserting while a deploy rolls.
ALTER TABLE "collect_pass" ADD COLUMN IF NOT EXISTS "failure_reasons" jsonb DEFAULT '{}'::jsonb NOT NULL;
