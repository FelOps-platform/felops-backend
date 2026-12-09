-- FelOps stale running tool execution reaper for Supabase.
-- Run manually in the SQL editor, or uncomment the pg_cron block to schedule it.
-- Marks executions stuck in 'running' for over 5 minutes (well past the 20s execution timeout,
-- e.g. after a Heroku dyno crash, OOM, or restart) as 'failed' so retries do not loop on 202.

UPDATE executions
SET status = 'failed',
    error_code = 'EXECUTION_STALLED',
    error_message = 'Tool execution did not complete before process timeout or restart',
    retryable = true,
    finished_at = now()
WHERE status = 'running'
  AND created_at <= now() - interval '5 minutes';

-- Optional: schedule every 5 minutes with pg_cron (enable the extension first).
-- SELECT cron.schedule(
--   'felops-reap-stale-running-executions',
--   '*/5 * * * *',
--   $$
--     UPDATE executions
--     SET status = 'failed',
--         error_code = 'EXECUTION_STALLED',
--         error_message = 'Tool execution did not complete before process timeout or restart',
--         retryable = true,
--         finished_at = now()
--     WHERE status = 'running'
--       AND created_at <= now() - interval '5 minutes';
--   $$
-- );
