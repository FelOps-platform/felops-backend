-- FelOps stale knowledge ingestion reaper for Supabase.
-- Run manually in the SQL editor, or uncomment the pg_cron block to schedule it.
-- Marks knowledge_sources stuck in 'processing' for over 2 hours as 'failed'
-- (e.g. missed AI webhook or failed retry rollback) so owners can retry them.

UPDATE knowledge_sources
SET status = 'failed',
    error_message = 'Ingestion timed out before completion callback',
    updated_at = now()
WHERE status = 'processing'
  AND updated_at <= now() - interval '2 hours';

-- Optional: schedule daily at 03:00 UTC with pg_cron (enable the extension first).
-- SELECT cron.schedule(
--   'felops-reap-stale-knowledge',
--   '0 3 * * *',
--   $$
--     UPDATE knowledge_sources
--     SET status = 'failed',
--         error_message = 'Ingestion timed out before completion callback',
--         updated_at = now()
--     WHERE status = 'processing'
--       AND updated_at <= now() - interval '2 hours';
--   $$
-- );
