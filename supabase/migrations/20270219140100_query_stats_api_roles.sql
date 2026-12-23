-- admin_query_stats lists the statements the apps run: those of the roles the
-- API connects as and switches to (authenticator, anon, authenticated,
-- service_role). Statements of the database owner and of the platform's own
-- services (migrations, scheduled jobs, auth and storage housekeeping) are
-- left out of the monitor's "Top queries" table.
--
-- The body starts from the latest definition (20260706000000_query_stats.sql);
-- only the role condition is new.

CREATE OR REPLACE FUNCTION public.admin_query_stats(limit_count int DEFAULT 50)
RETURNS TABLE (
  query text,
  calls bigint,
  total_exec_ms double precision,
  mean_exec_ms double precision,
  rows_returned bigint
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  select
    left(s.query, 500) as query,
    s.calls,
    s.total_exec_time as total_exec_ms,
    s.mean_exec_time as mean_exec_ms,
    s.rows as rows_returned
  from extensions.pg_stat_statements s
  where s.query not in ('BEGIN', 'COMMIT')
    and pg_catalog.pg_has_role('authenticator', s.userid, 'MEMBER')
  order by s.total_exec_time desc
  limit greatest(1, least(limit_count, 200));
$$;

REVOKE ALL ON FUNCTION public.admin_query_stats(int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_query_stats(int) TO service_role;
