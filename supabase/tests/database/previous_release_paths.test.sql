-- What the previous release of the apps does with this schema while its
-- replacement is being deployed (20270222100400). Every statement below is the
-- one the old code sends, as the role it uses. The migration that removes these
-- paths removes this file.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(25);

-- Two Twitch signups; the signup triggers write users, integrations and
-- integrations_twitch.
INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('79000000-0000-4000-8000-0000000000a1', 'previous-a@test.local', '{"provider":"twitch"}',
   '{"provider_id":"9790000001","nickname":"previous_a"}'),
  ('79000000-0000-4000-8000-0000000000b1', 'previous-b@test.local', '{"provider":"twitch"}',
   '{"provider_id":"9790000002","nickname":"previous_b"}');
INSERT INTO public.integrations_discord (user_id, discord_user_id, discord_username) VALUES
  ('79000000-0000-4000-8000-0000000000a1', '979000000000000001', 'previous_a'),
  ('79000000-0000-4000-8000-0000000000b1', '979000000000000002', 'previous_b');

SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"79000000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal1"}';

-- 1. The Twitch callback saves the tokens, then the scopes --------------------------------
SELECT lives_ok($$UPDATE public.integrations_twitch SET
    access_token_ciphertext = 'ac', access_token_iv = 'ai', access_token_tag = 'at',
    refresh_token_ciphertext = 'rc', refresh_token_iv = 'ri', refresh_token_tag = 'rt'
  WHERE user_id = '79000000-0000-4000-8000-0000000000a1'$$, 'the callback saves the tokens');
SELECT lives_ok($$UPDATE public.integrations_twitch SET twitch_scopes = ARRAY['clips:edit'], scopes_synced_at = now()
  WHERE user_id = '79000000-0000-4000-8000-0000000000a1'$$, 'the callback saves the scopes');
SELECT is_empty($$WITH u AS (UPDATE public.integrations_twitch SET access_token_ciphertext = 'planted'
    WHERE user_id = '79000000-0000-4000-8000-0000000000b1' RETURNING 1) SELECT * FROM u$$,
  'another user''s tokens are out of reach');
SELECT throws_ok($$UPDATE public.integrations_twitch SET refresh_token_ciphertext = repeat('x', 4001)$$, '23514', NULL,
  'a token longer than any real one is refused');
SELECT throws_ok('SELECT access_token_ciphertext FROM public.integrations_twitch', '42501', NULL,
  'the token columns stay unreadable');
SELECT throws_ok($$UPDATE public.integrations_twitch SET twitch_user_id = '9790000002'$$, '42501', NULL,
  'the channel of the row can''t be changed');
SELECT throws_ok($$UPDATE public.integrations_twitch SET user_id = '79000000-0000-4000-8000-0000000000b1'$$, '42501', NULL,
  'nor its user');

-- 2. Unlinking Discord ----------------------------------------------------------------------
SELECT is_empty($$WITH d AS (DELETE FROM public.integrations_discord
    WHERE user_id = '79000000-0000-4000-8000-0000000000b1' RETURNING 1) SELECT * FROM d$$,
  'another user''s Discord link is out of reach');
SELECT results_eq($$WITH d AS (DELETE FROM public.integrations_discord
    WHERE user_id = '79000000-0000-4000-8000-0000000000a1' RETURNING discord_user_id) SELECT * FROM d$$,
  ARRAY['979000000000000001'], 'the dashboard removes the user''s own Discord link');

-- 3. A clip from a VOD -------------------------------------------------------------------------
SELECT lives_ok($$INSERT INTO public.pending_clips (id, clip_id, broadcaster_id, status, retry_count, max_retries,
    created_at, last_checked_at, next_retry_at, error_message)
  VALUES (gen_random_uuid(), 'PreviousClip-1', '9790000001', 'pending', 0, 20, now(), NULL, now(), NULL)$$,
  'the dashboard adds a clip made from a VOD');
SELECT throws_ok($$INSERT INTO public.pending_clips (clip_id, broadcaster_id) VALUES ('PreviousClip-2', '9790000002')$$,
  '42501', NULL, 'but not to another channel');
SELECT throws_ok($$INSERT INTO public.pending_clips (clip_id, broadcaster_id) VALUES (repeat('x', 201), '9790000001')$$,
  '23514', NULL, 'nor with an id longer than any clip has');
SELECT throws_ok('SELECT clip_id FROM public.pending_clips', '42501', NULL, 'the clips in the queue stay unreadable');
RESET ROLE;

INSERT INTO public.pending_clips (clip_id, broadcaster_id)
  SELECT 'PreviousClip-fill-' || n, '9790000001' FROM generate_series(1, 9998) n;
SET LOCAL ROLE authenticated;
SELECT lives_ok($$INSERT INTO public.pending_clips (clip_id, broadcaster_id) VALUES ('PreviousClip-10000', '9790000001')$$,
  'a channel holds 10,000 pending clips');
SELECT throws_ok($$INSERT INTO public.pending_clips (clip_id, broadcaster_id) VALUES ('PreviousClip-10001', '9790000001')$$,
  '23514', 'pending_clips row limit reached (10000)', 'and no more');
RESET ROLE;

-- Visitors get none of it ---------------------------------------------------------------------
SET LOCAL ROLE anon;
SET LOCAL "request.jwt.claims" TO '{"role":"anon"}';
SELECT throws_ok($$UPDATE public.integrations_twitch SET twitch_scopes = '{}'$$, '42501', NULL, 'anon writes no Twitch row');
SELECT throws_ok($$DELETE FROM public.integrations_discord$$, '42501', NULL, 'anon removes no Discord link');
SELECT throws_ok($$INSERT INTO public.pending_clips (clip_id, broadcaster_id) VALUES ('PreviousClip-3', '9790000001')$$,
  '42501', NULL, 'anon adds no pending clip');

-- 4 and 5. The two rows of clips on the public pages, read without a session. The old code
-- shows its fixed example clips when the call is refused.
SELECT throws_ok('SELECT * FROM public.get_showcase_clips(12, 2)', '42501', NULL, 'the home page falls back to the example clips');
SELECT throws_ok('SELECT * FROM public.get_showcase_clips(24, 5)', '42501', NULL, 'so does the overlays page');
RESET ROLE;

-- 6. The scheduler publishes what is due ----------------------------------------------------------
INSERT INTO public.cms_authors (id, slug, name) VALUES ('79000000-0000-4000-8000-0000000000c1', 'previous-writer', 'Writer');
INSERT INTO public.cms_content (id, type, title, slug, status, publish_at) VALUES
  ('79000000-0000-4000-8000-0000000000d1', 'blog', 'Due', 'previous-due', 'scheduled', now() - interval '1 minute'),
  ('79000000-0000-4000-8000-0000000000d2', 'blog', 'Later', 'previous-later', 'scheduled', now() + interval '1 hour'),
  ('79000000-0000-4000-8000-0000000000d3', 'blog', 'No author', 'previous-no-author', 'scheduled', now() - interval '1 minute');
INSERT INTO public.cms_content_authors (content_id, author_id) VALUES
  ('79000000-0000-4000-8000-0000000000d1', '79000000-0000-4000-8000-0000000000c1'),
  ('79000000-0000-4000-8000-0000000000d2', '79000000-0000-4000-8000-0000000000c1');

SET LOCAL ROLE service_role;
CREATE TEMP TABLE claimed ON COMMIT DROP AS SELECT * FROM public.cms_claim_due_scheduled(p_limit => 20);
RESET ROLE;
SELECT results_eq('SELECT content_id, ok FROM claimed ORDER BY content_id',
  $$VALUES ('79000000-0000-4000-8000-0000000000d1'::uuid, true), ('79000000-0000-4000-8000-0000000000d3'::uuid, false)$$,
  'the scheduler gets one row for each post that was due');
SELECT results_eq($$SELECT result ? 'before', result ? 'after' FROM claimed WHERE ok$$,
  'VALUES (true, true)', 'with what it needs to refresh the site');
SELECT results_eq($$SELECT status::text COLLATE "default" FROM public.cms_content WHERE id::text LIKE '79000000-%' ORDER BY id$$,
  ARRAY['published', 'scheduled', 'draft'], 'the due post is live, the later one waits, the one that can''t go live is a draft');
SELECT is_empty('SELECT * FROM public.cms_claim_due_scheduled(20)', 'a second tick finds nothing');
UPDATE public.cms_content SET publish_at = now() - interval '1 minute',
  planned_revision_id = (SELECT r.id FROM public.cms_revisions r WHERE r.content_id = '79000000-0000-4000-8000-0000000000d1' LIMIT 1)
  WHERE id = '79000000-0000-4000-8000-0000000000d1';
SELECT results_eq('SELECT (SELECT count(*)::int FROM public.cms_claim_due_scheduled(20)), (SELECT count(*)::int FROM public.cms_due_scheduled(20))',
  'VALUES (0, 1)', 'a planned update of a live post waits for the new scheduler');

SELECT * FROM finish();
ROLLBACK;
