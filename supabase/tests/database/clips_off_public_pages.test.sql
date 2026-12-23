-- A streamer can keep their clips off our public pages (20270224100300).
-- Run: supabase test db --local
begin;
create extension if not exists pgtap with schema extensions;
select plan(12);

-- A switches their clips off, B leaves the switch alone, C never saved any preferences.
insert into auth.users (id, email, raw_app_meta_data, raw_user_meta_data) values
  ('5b000000-0000-4000-8000-0000000000a1', 'showcase-a@test.local', '{"provider":"email"}', '{}'),
  ('5b000000-0000-4000-8000-0000000000b1', 'showcase-b@test.local', '{"provider":"email"}', '{}'),
  ('5b000000-0000-4000-8000-0000000000c1', 'showcase-c@test.local', '{"provider":"email"}', '{}');
insert into public.integrations (user_id)
  select id from auth.users where email like 'showcase-_@test.local' on conflict (user_id) do nothing;
insert into public.integrations_twitch (user_id, twitch_username, twitch_user_id) values
  ('5b000000-0000-4000-8000-0000000000a1', 'showcase_a', '9831000001'),
  ('5b000000-0000-4000-8000-0000000000b1', 'showcase_b', '9831000002'),
  ('5b000000-0000-4000-8000-0000000000c1', 'showcase_c', '9831000003');
insert into public.clips (twitch_clip_id, title, creator_name, url, thumbnail_url, broadcaster_name, created_at_twitch, user_id, broadcaster_id, creator_id, view_count)
  select 'sw831-' || right(it.twitch_username, 1), 'A showcase clip', 'x', 'https://clips.twitch.tv/x', 'https://static-cdn.jtvnw.net/x.jpg',
    it.twitch_username, now(), it.user_id, it.twitch_user_id, it.twitch_user_id, 1000000
  from public.integrations_twitch it where it.twitch_username like 'showcase\__';
delete from public.user_preferences where user_id in (select id from auth.users where email like 'showcase-_@test.local');
insert into public.user_preferences (user_id) values
  ('5b000000-0000-4000-8000-0000000000a1'), ('5b000000-0000-4000-8000-0000000000b1');

create function pg_temp.shown() returns setof text language sql as
  $$select twitch_clip_id from public.get_showcase_clips(24, 5) where twitch_clip_id like 'sw831-%' order by 1$$;

select results_eq('select pg_temp.shown()', array['sw831-a', 'sw831-b', 'sw831-c'], 'clips show by default, also without a preferences row');

set local role authenticated;
set local "request.jwt.claims" to '{"sub":"5b000000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal1"}';
select lives_ok($$update public.user_preferences set show_clips_publicly = false where user_id = '5b000000-0000-4000-8000-0000000000a1'$$,
  'a streamer switches their own clips off');
select is_empty($$with u as (update public.user_preferences set show_clips_publicly = false
  where user_id = '5b000000-0000-4000-8000-0000000000b1' returning 1) select * from u$$, 'and not someone else''s');
reset role;

select results_eq('select pg_temp.shown()', array['sw831-b', 'sw831-c'], 'their clips are gone from the public pages, the others stay');
select results_eq($$select title from public.clips where twitch_clip_id = 'sw831-a'$$, array['A showcase clip'], 'the clip itself stays in their library');

set local role service_role;
select results_eq($$select * from public.get_hidden_showcase_channels(array['Showcase_A', 'Showcase_B', 'nobody'])$$,
  array['showcase_a'], 'of the example clips'' channels, the one that switched off is named, whatever the case');
select is_empty($$select * from public.get_hidden_showcase_channels(array['Showcase_B'])$$, 'no other channel is');
reset role;

update public.user_preferences set show_clips_publicly = true where user_id = '5b000000-0000-4000-8000-0000000000a1';
select results_eq('select pg_temp.shown()', array['sw831-a', 'sw831-b', 'sw831-c'], 'switching it on again brings them back');

select ok(not has_function_privilege(r, 'public.get_hidden_showcase_channels(text[])', 'execute'), r || ' cannot call the lookup')
  from unnest(array['anon', 'authenticated']) as r;
select ok(not has_function_privilege(r, 'public.get_showcase_clips(integer, integer)', 'execute'), r || ' cannot call the showcase function')
  from unnest(array['anon', 'authenticated']) as r;

select * from finish();
rollback;
