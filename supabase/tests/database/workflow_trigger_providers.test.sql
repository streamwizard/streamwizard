-- Where workflow events come from (20270228103600): Twitch, StreamWizard itself
-- and our Discord bot. A provider nobody sends events for is refused.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(4);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('5d900000-0000-4000-8000-0000000000a1', 'trigger-providers@test.local', '{"provider":"email"}', '{}');
INSERT INTO public.workflows (id, user_id, name)
  SELECT ('5d900000-0000-4000-8000-0000000000f' || n)::uuid, '5d900000-0000-4000-8000-0000000000a1', 'Providers' FROM generate_series(1, 4) n;

SELECT lives_ok(format($$INSERT INTO public.workflow_triggers (workflow_id, user_id, provider, event_type, trigger_type)
  VALUES ('5d900000-0000-4000-8000-0000000000f%s', '5d900000-0000-4000-8000-0000000000a1', %L, 'test.event', 'test.event')$$, n, provider), provider)
FROM unnest(ARRAY['twitch', 'streamwizard', 'discord']) WITH ORDINALITY p(provider, n);
SELECT throws_ok($$INSERT INTO public.workflow_triggers (workflow_id, user_id, provider, event_type, trigger_type)
  VALUES ('5d900000-0000-4000-8000-0000000000f4', '5d900000-0000-4000-8000-0000000000a1', 'other', 'test.event', 'test.event')$$,
  '23514', NULL, 'another provider is refused');

SELECT * FROM finish();
ROLLBACK;
