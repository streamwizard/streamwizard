-- The social stats tables: written by the service role only, readable by the
-- PostHog warehouse through the analytics views, never from the API.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(21);

-- RLS is on --------------------------------------------------------------------
SELECT ok((SELECT relrowsecurity FROM pg_class WHERE oid = 'public.social_channel_days'::regclass), 'RLS on social_channel_days');
SELECT ok((SELECT relrowsecurity FROM pg_class WHERE oid = 'public.social_channel_snapshots'::regclass), 'RLS on social_channel_snapshots');
SELECT ok((SELECT relrowsecurity FROM pg_class WHERE oid = 'public.social_traffic_days'::regclass), 'RLS on social_traffic_days');
SELECT ok((SELECT relrowsecurity FROM pg_class WHERE oid = 'public.social_posts'::regclass), 'RLS on social_posts');
SELECT ok((SELECT relrowsecurity FROM pg_class WHERE oid = 'public.social_post_snapshots'::regclass), 'RLS on social_post_snapshots');

-- Nobody from the API can read or write them ---------------------------------------
SELECT ok(NOT has_table_privilege('anon', 'public.social_channel_days', 'SELECT'), 'anon cannot read social_channel_days');
SELECT ok(NOT has_table_privilege('authenticated', 'public.social_channel_days', 'SELECT'), 'authenticated cannot read social_channel_days');
SELECT ok(NOT has_table_privilege('authenticated', 'public.social_channel_days', 'INSERT'), 'authenticated cannot write social_channel_days');
SELECT ok(NOT has_table_privilege('authenticated', 'public.social_posts', 'SELECT'), 'authenticated cannot read social_posts');
SELECT ok(NOT has_table_privilege('authenticated', 'public.social_post_snapshots', 'UPDATE'), 'authenticated cannot change social_post_snapshots');

-- The warehouse reads the views, not the tables ----------------------------------------
SELECT ok(has_table_privilege('analytics_reader', 'analytics.social_channel_days', 'SELECT'), 'reader can read analytics.social_channel_days');
SELECT ok(has_table_privilege('analytics_reader', 'analytics.social_channel_snapshots', 'SELECT'), 'reader can read analytics.social_channel_snapshots');
SELECT ok(has_table_privilege('analytics_reader', 'analytics.social_traffic_days', 'SELECT'), 'reader can read analytics.social_traffic_days');
SELECT ok(has_table_privilege('analytics_reader', 'analytics.social_posts', 'SELECT'), 'reader can read analytics.social_posts');
SELECT ok(has_table_privilege('analytics_reader', 'analytics.social_post_snapshots', 'SELECT'), 'reader can read analytics.social_post_snapshots');
SELECT ok(NOT has_table_privilege('analytics_reader', 'public.social_channel_days', 'SELECT'), 'reader cannot read the table itself');

SELECT hasnt_column('analytics', 'social_posts', 'title', 'analytics.social_posts leaves the title behind');
SELECT hasnt_column('analytics', 'social_channel_snapshots', 'channel_name', 'analytics.social_channel_snapshots leaves the name behind');

-- Unknown platforms are refused, and snapshots follow their post ------------------------
SELECT throws_ok(
  $$ INSERT INTO public.social_posts (platform, post_id, channel_id, url) VALUES ('myspace', 'p1', 'c1', 'https://example.com') $$,
  '23514', NULL, 'an unknown platform is refused'
);

INSERT INTO public.social_posts (platform, post_id, channel_id, url) VALUES ('youtube', 'vid1', 'UC1', 'https://www.youtube.com/watch?v=vid1');
INSERT INTO public.social_post_snapshots (platform, post_id, day, views) VALUES ('youtube', 'vid1', '2026-12-15', 10);
SELECT is((SELECT views FROM analytics.social_post_snapshots WHERE post_id = 'vid1'), 10::bigint, 'the view shows the snapshot');
DELETE FROM public.social_posts WHERE post_id = 'vid1';
SELECT is((SELECT count(*)::int FROM public.social_post_snapshots WHERE post_id = 'vid1'), 0, 'snapshots go with their post');

SELECT * FROM finish();
ROLLBACK;
