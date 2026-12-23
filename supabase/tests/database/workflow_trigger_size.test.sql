-- workflow_triggers size limits (20270221100600): the largest settings a
-- streamer can make still save; anything past the limit is refused, for a
-- save through the function and for a write to the table.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(11);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('56400000-0000-4000-8000-0000000000a1', 'wf-size@test.local', '{"provider":"email"}', '{}');

-- A chat trigger with both people lists full: 100 entries each, ids of 20 digits, names of 50 characters.
CREATE TEMP TABLE full_chat ON COMMIT DROP AS
  SELECT jsonb_build_object(
    'command', '!' || repeat('a', 30),
    'who', jsonb_build_object(
      'roles', '["everyone","follower","subscriber","vip","moderator","lead_moderator","broadcaster","founder","artist"]'::jsonb,
      'minSubTier', '3', 'minSubMonths', 240, 'minFollowDays', 3650, 'allowUsers', people, 'blockUsers', people, 'allowSharedChat', true),
    'cooldown', '{"globalSeconds":86400,"userSeconds":86400}'::jsonb) AS config
  FROM (SELECT jsonb_agg(jsonb_build_object('id', lpad(n::text, 20, '9'), 'login', lpad(n::text, 50, 'x'))) AS people FROM generate_series(1, 100) n) p;
GRANT SELECT ON full_chat TO authenticated;

SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"56400000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal1"}';

SELECT lives_ok(
  $$SELECT * FROM public.save_workflow_version(NULL, 'Chat', false, jsonb_build_object('nodes', (SELECT config FROM full_chat)), 1, 'twitch', 'stream.chat_message', 'twitch.chat_message', (SELECT config FROM full_chat))$$,
  'a chat trigger with both people lists full saves');
SELECT cmp_ok((SELECT octet_length(config::text) FROM full_chat), '<', 262144 / 10, 'and takes less than a tenth of the limit');
SELECT lives_ok(
  $$SELECT * FROM public.save_workflow_version(NULL, 'Big', false, jsonb_build_object('c', repeat('x', 262000)), 1, 'twitch', 'stream.raid', 'twitch.raid', jsonb_build_object('c', repeat('x', 262000)))$$,
  'settings as large as a definition may be save');
SELECT throws_ok(
  $$SELECT * FROM public.save_workflow_version(NULL, 'Too big', false, '{}', 1, 'twitch', 'stream.raid', 'twitch.raid', jsonb_build_object('c', repeat('x', 262144)))$$,
  '23514', NULL, 'larger settings are refused');

CREATE TEMP TABLE schedule ON COMMIT DROP AS
  SELECT * FROM public.save_workflow_version(NULL, 'Schedule', false, '{}', 1, 'streamwizard', 'schedule.time', 'flow.schedule',
    jsonb_build_object('schedule', jsonb_build_object('days', '[0,1,2,3,4,5,6]'::jsonb, 'time', '23:59', 'timeZone', repeat('z', 64))));
SELECT cmp_ok(
  (SELECT octet_length(t.config::text) FROM public.workflow_triggers t JOIN schedule s ON s.workflow_id = t.workflow_id), '<', 200,
  'the largest schedule saves and is small');
SELECT throws_ok(
  $$UPDATE public.workflow_triggers SET config = jsonb_build_object('c', repeat('x', 4096)) WHERE workflow_id = (SELECT workflow_id FROM schedule)$$,
  '23514', NULL, 'a schedule with more than 4 kB of settings is refused');
SELECT throws_ok(
  $$UPDATE public.workflow_triggers SET event_type = 'schedule.time' WHERE config ? 'who'$$,
  '23514', NULL, 'a row with larger settings cannot become a schedule');

SELECT lives_ok(
  $$SELECT * FROM public.save_workflow_version((SELECT workflow_id FROM schedule), 'Waits', false, '{}', 1, 'twitch', 'stream.raid', 'twitch.raid', '{}', NULL,
    (SELECT array_agg('stream.' || lpad(n::text, 73, 'a')) FROM generate_series(1, 20) n))$$,
  '20 awaited event types of 80 characters save');
SELECT throws_ok(
  $$UPDATE public.workflow_triggers SET listens_to = ARRAY[repeat('a', 2048)] WHERE workflow_id = (SELECT workflow_id FROM schedule)$$,
  '23514', NULL, 'one very long awaited event type is refused');
SELECT throws_ok(
  $$UPDATE public.workflow_triggers SET listens_to = (SELECT array_agg(repeat('a', 200)) FROM generate_series(1, 20)) WHERE workflow_id = (SELECT workflow_id FROM schedule)$$,
  '23514', NULL, '20 long ones are refused');
SELECT throws_ok(
  $$UPDATE public.workflow_triggers SET event_type = 'stream.' || repeat('a', 74) WHERE workflow_id = (SELECT workflow_id FROM schedule)$$,
  '23514', NULL, 'an event type over 80 characters is refused');
RESET ROLE;

SELECT * FROM finish();
ROLLBACK;
