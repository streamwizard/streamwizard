-- Who may join the channel that says who has a post open (20261230160000).
-- Realtime decides it by trying a row in realtime.messages as the person who
-- asks, with the channel's name in `realtime.topic`. This does the same.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(23);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('71800000-0000-4000-8000-0000000000a1', 'sw718-admin@test.local', '{"provider":"email"}', '{}'),
  ('71800000-0000-4000-8000-0000000000b1', 'sw718-user@test.local', '{"provider":"email"}', '{}');
INSERT INTO public.user_roles (user_id, role) VALUES ('71800000-0000-4000-8000-0000000000a1', 'admin');

-- What someone may do on a channel, as "read broadcast, read presence, send broadcast, send presence".
CREATE FUNCTION pg_temp.can(p_role text, p_claims text, p_topic text)
RETURNS text
LANGUAGE plpgsql
AS $$
DECLARE
  kind text;
  done text[] := '{}';
BEGIN
  INSERT INTO realtime.messages (topic, extension) VALUES (p_topic, 'broadcast'), (p_topic, 'presence');
  PERFORM set_config('realtime.topic', p_topic, true), set_config('request.jwt.claims', p_claims, true);
  EXECUTE format('SET LOCAL ROLE %I', p_role);
  FOREACH kind IN ARRAY ARRAY['broadcast', 'presence'] LOOP
    IF EXISTS (SELECT 1 FROM realtime.messages WHERE topic = p_topic AND extension = kind) THEN
      done := done || ('read ' || kind);
    END IF;
  END LOOP;
  FOREACH kind IN ARRAY ARRAY['broadcast', 'presence'] LOOP
    BEGIN
      INSERT INTO realtime.messages (topic, extension) VALUES (p_topic, kind);
      done := done || ('send ' || kind);
    EXCEPTION WHEN insufficient_privilege THEN
      NULL;
    END;
  END LOOP;
  RESET ROLE;
  RETURN array_to_string(done, ', ');
END;
$$;

-- An aal2 token says when its authenticator code was entered; a strong session's is recent.
CREATE TEMP TABLE who (name text PRIMARY KEY, role text, claims text);
INSERT INTO who VALUES
  ('admin', 'authenticated', format('{"sub":"71800000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal2","amr":[{"method":"totp","timestamp":%s}]}',
    floor(extract(epoch FROM now())))),
  ('admin with an old code', 'authenticated', format('{"sub":"71800000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal2","amr":[{"method":"totp","timestamp":%s}]}',
    floor(extract(epoch FROM now() - interval '13 hours')))),
  ('admin at aal1', 'authenticated', '{"sub":"71800000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal1"}'),
  ('admin without an aal', 'authenticated', '{"sub":"71800000-0000-4000-8000-0000000000a1","role":"authenticated"}'),
  ('other user', 'authenticated', format('{"sub":"71800000-0000-4000-8000-0000000000b1","role":"authenticated","aal":"aal2","amr":[{"method":"totp","timestamp":%s}]}',
    floor(extract(epoch FROM now())))),
  ('anon', 'anon', '{"role":"anon"}');
CREATE FUNCTION pg_temp.can(p_who text, p_topic text)
RETURNS text
LANGUAGE sql
AS $$ SELECT pg_temp.can(role, claims, p_topic) FROM who WHERE name = p_who $$;

SELECT ok((SELECT relrowsecurity FROM pg_class WHERE oid = 'realtime.messages'::regclass), 'RLS is on');
SELECT policies_are('realtime', 'messages',
  ARRAY['Admins see who has a post open', 'Admins say they have a post open'], 'there are no other policies');
SELECT policy_roles_are('realtime', 'messages', 'Admins see who has a post open', ARRAY['authenticated']);
SELECT policy_roles_are('realtime', 'messages', 'Admins say they have a post open', ARRAY['authenticated']);

-- A post's channel --------------------------------------------------------------------
SELECT is(pg_temp.can('admin', 'cms-post:71800000-0000-4000-8000-000000000001'),
  'read broadcast, read presence, send presence', 'an admin joins and says they are there, and broadcasts nothing');
SELECT is(pg_temp.can('admin at aal1', 'cms-post:71800000-0000-4000-8000-000000000001'), '',
  'an admin without the second step cannot join');
SELECT is(pg_temp.can('admin without an aal', 'cms-post:71800000-0000-4000-8000-000000000001'), '',
  'nor one whose session does not say');
SELECT is(pg_temp.can('admin with an old code', 'cms-post:71800000-0000-4000-8000-000000000001'), '',
  'nor one whose code was entered too long ago');
SELECT is(pg_temp.can('other user', 'cms-post:71800000-0000-4000-8000-000000000001'), '',
  'nor someone who is not an admin');
SELECT is(pg_temp.can('anon', 'cms-post:71800000-0000-4000-8000-000000000001'), '', 'nor someone signed out');

-- Any other channel is as closed as it was ----------------------------------------------
SELECT is(pg_temp.can('admin', topic), '', format('an admin cannot join "%s"', topic))
FROM unnest(ARRAY[
  'cms-post:',
  'cms-post:*',
  'cms-post:not-a-post',
  'cms-post:71800000-0000-4000-8000-000000000001:more',
  'cms-post:71800000-0000-4000-8000-00000000000A',
  'x-cms-post:71800000-0000-4000-8000-000000000001',
  E'cms-post:71800000-0000-4000-8000-000000000001\nmore',
  '71800000-0000-4000-8000-000000000001',
  'ticket:71800000-0000-4000-8000-000000000001'
]) AS topic;

-- The channel someone joined is the only one the rows are for ---------------------------
INSERT INTO realtime.messages (topic, extension) VALUES ('cms-post:71800000-0000-4000-8000-000000000002', 'presence');
SELECT set_config('realtime.topic', 'cms-post:71800000-0000-4000-8000-000000000003', true),
  set_config('request.jwt.claims', (SELECT claims FROM who WHERE name = 'admin'), true) \gset ignored_
SET LOCAL ROLE authenticated;
SELECT is_empty($$SELECT 1 FROM realtime.messages WHERE topic = 'cms-post:71800000-0000-4000-8000-000000000002'$$,
  'on one post an admin reads nothing of another');
SELECT throws_ok(
  $$INSERT INTO realtime.messages (topic, extension) VALUES ('cms-post:71800000-0000-4000-8000-000000000002', 'presence')$$,
  '42501', NULL, 'and says nothing there');
SELECT is_empty('UPDATE realtime.messages SET event = ''x'' RETURNING 1', 'what is there cannot be changed');
SELECT throws_ok('DELETE FROM realtime.messages', '42501', NULL, 'or deleted');
RESET ROLE;

SELECT * FROM finish();
ROLLBACK;
