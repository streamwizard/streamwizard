-- alert_worker_tick_persist saves what the alert worker found in one pass, and
-- leaves a silence to the admin who set or cleared it (20261231110000).
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(10);

SELECT ok(NOT has_function_privilege('anon', 'public.alert_worker_tick_persist(jsonb, jsonb, text, text)', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.alert_worker_tick_persist(jsonb, jsonb, text, text)', 'EXECUTE'),
  'browser roles cannot save a pass');

-- One alert silenced and one unsilenced while the pass was running.
INSERT INTO public.alert_state (rule_id, env, entity_id, status, severity, consecutive_breaches, silenced_until) VALUES
  ('pgtap.rule', 'dev', 'silenced-meanwhile', 'firing', 'warn', 3, '2027-01-01T12:00:00Z'),
  ('pgtap.rule', 'dev', 'unsilenced-meanwhile', 'firing', 'warn', 3, NULL);
INSERT INTO public.alert_locks (name, expires_at, locked_by) VALUES
  ('pgtap-lock', now() + interval '1 minute', 'pass-1');

SET LOCAL ROLE service_role;
SELECT lives_ok($$SELECT public.alert_worker_tick_persist(
  '[{"rule_id": "pgtap.rule", "env": "dev", "entity_id": "silenced-meanwhile", "status": "firing",
     "severity": "crit", "consecutive_breaches": 4, "silenced_until": null, "notify_failed": true},
    {"rule_id": "pgtap.rule", "env": "dev", "entity_id": "unsilenced-meanwhile", "status": "ok",
     "severity": null, "consecutive_breaches": 0, "silenced_until": "2027-01-01T12:00:00Z"},
    {"rule_id": "pgtap.rule", "env": "dev", "entity_id": "new", "status": "ok",
     "severity": "warn", "consecutive_breaches": 1}]'::jsonb,
  '[{"rule_id": "pgtap.rule", "env": "dev", "entity_id": "unsilenced-meanwhile", "event_type": "resolved"},
    {"rule_id": "pgtap.rule", "env": "dev", "entity_id": "new", "event_type": "fired", "created_at": "2026-01-01T12:00:00Z"}]'::jsonb,
  'pgtap-lock', 'pass-1')$$, 'the worker saves a pass');
RESET ROLE;

SELECT is((SELECT silenced_until FROM public.alert_state WHERE rule_id = 'pgtap.rule' AND entity_id = 'silenced-meanwhile'),
  '2027-01-01T12:00:00Z'::timestamptz, 'a silence set during the pass is kept');
SELECT is((SELECT silenced_until FROM public.alert_state WHERE rule_id = 'pgtap.rule' AND entity_id = 'unsilenced-meanwhile'),
  NULL::timestamptz, 'a silence cleared during the pass stays cleared');
SELECT results_eq($$SELECT status, severity, consecutive_breaches, notify_failed FROM public.alert_state
    WHERE rule_id = 'pgtap.rule' AND entity_id = 'silenced-meanwhile'$$,
  $$VALUES ('firing', 'crit', 4, true)$$, 'the rest of an existing row is updated');
SELECT results_eq($$SELECT status, severity, consecutive_breaches FROM public.alert_state
    WHERE rule_id = 'pgtap.rule' AND entity_id = 'unsilenced-meanwhile'$$,
  $$VALUES ('ok', NULL::text, 0)$$, 'a resolved row is updated');
SELECT results_eq($$SELECT status, consecutive_breaches, silenced_until FROM public.alert_state
    WHERE rule_id = 'pgtap.rule' AND entity_id = 'new'$$,
  $$VALUES ('ok', 1, NULL::timestamptz)$$, 'a new row is added');
SELECT is((SELECT created_at FROM public.alert_events WHERE rule_id = 'pgtap.rule' AND event_type = 'resolved'),
  now(), 'a history event gets the time it is saved');
SELECT is((SELECT created_at FROM public.alert_events WHERE rule_id = 'pgtap.rule' AND event_type = 'fired'),
  '2026-01-01T12:00:00Z'::timestamptz, 'unless it brings the time it happened');
SELECT is((SELECT count(*)::int FROM public.alert_locks WHERE name = 'pgtap-lock'), 0, 'the lock is released');

SELECT * FROM finish();
ROLLBACK;
