-- The analytics views filter their own rows first.
--
-- Each view in the analytics schema decides which rows leave the database:
-- most of them skip accounts in analytics_opt_outs. With security_barrier on,
-- Postgres applies a view's own conditions before any condition, function or
-- operator in the query that reads it, so a query only ever works with rows
-- the view returns.
--
-- The option is set on every view in the schema, also on the ones that filter
-- nothing today (plans, products, social_*), so the rule is the same for all
-- of them and a filter added later is covered from the start. The rows and
-- columns each view returns do not change.
--
-- `create or replace view ... with (...)` replaces a view's options, so a
-- migration that redefines one of these views, or adds a new one, lists both:
--   with (security_invoker = false, security_barrier = true)
-- analytics_views.test.sql fails for a view in this schema without it.

do $$
declare
  v record;
begin
  for v in
    select c.oid::regclass as name
    from pg_catalog.pg_class c
    where c.relnamespace = 'analytics'::regnamespace
      and c.relkind = 'v'
  loop
    execute format('alter view %s set (security_barrier = true)', v.name);
  end loop;
end
$$;
