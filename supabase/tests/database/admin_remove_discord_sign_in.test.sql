-- Unlink Discord in web-admin takes the Discord sign-in off the account
-- (20270224100200), never the last way in, and never another account's.
-- Run: supabase test db --local
begin;
create extension if not exists pgtap with schema extensions;
select plan(14);

-- A signs in with Twitch and has two Discord accounts on it. B only has
-- Discord. C has Twitch and Discord too and is left alone.
insert into auth.users (id, email, raw_app_meta_data, raw_user_meta_data) values
  ('5a000000-0000-4000-8000-0000000000a1', 'discord-a@test.local', '{"provider":"twitch","providers":["twitch","discord"],"note":"kept"}', '{"provider_id":"5a00001","nickname":"discord_a"}'),
  ('5a000000-0000-4000-8000-0000000000b1', 'discord-b@test.local', '{"provider":"discord","providers":["discord"]}', '{}'),
  ('5a000000-0000-4000-8000-0000000000c1', 'discord-c@test.local', '{"provider":"twitch","providers":["twitch","discord"]}', '{"provider_id":"5a00003","nickname":"discord_c"}');
insert into auth.identities (provider_id, user_id, identity_data, provider) values
  ('5a00001', '5a000000-0000-4000-8000-0000000000a1', '{"sub":"5a00001"}', 'twitch'),
  ('500000000000000001', '5a000000-0000-4000-8000-0000000000a1', '{"sub":"500000000000000001"}', 'discord'),
  ('500000000000000009', '5a000000-0000-4000-8000-0000000000a1', '{"sub":"500000000000000009"}', 'discord'),
  ('5a00002', '5a000000-0000-4000-8000-0000000000b1', '{"sub":"5a00002","provider_id":"5a00002","nickname":"discord_b"}', 'twitch'),
  ('500000000000000002', '5a000000-0000-4000-8000-0000000000b1', '{"sub":"500000000000000002"}', 'discord'),
  ('5a00003', '5a000000-0000-4000-8000-0000000000c1', '{"sub":"5a00003"}', 'twitch'),
  ('500000000000000003', '5a000000-0000-4000-8000-0000000000c1', '{"sub":"500000000000000003"}', 'discord');
-- Accounts are made with Twitch (20270226200000), so B's comes off again.
delete from public.integrations_twitch where user_id = '5a000000-0000-4000-8000-0000000000b1';
delete from auth.identities where provider_id = '5a00002';

set local role service_role;
select is(public.admin_remove_discord_sign_in('5a000000-0000-4000-8000-0000000000a1'), 'removed', 'the Discord sign-in is removed');
select is(public.admin_remove_discord_sign_in('5a000000-0000-4000-8000-0000000000a1'), 'none', 'a second time there is nothing to remove');
select is(public.admin_remove_discord_sign_in('5a000000-0000-4000-8000-0000000000b1'), 'last_method', 'the only way to sign in is refused');
select is(public.admin_remove_discord_sign_in('5a000000-0000-4000-8000-0000000000ff'), 'none', 'an unknown account has none');
reset role;

select results_eq($$select provider_id from auth.identities where user_id = '5a000000-0000-4000-8000-0000000000a1'$$,
  array['5a00001'], 'both Discord accounts are off it, Twitch stays');
select is((select raw_app_meta_data from auth.users where id = '5a000000-0000-4000-8000-0000000000a1'),
  '{"provider":"twitch","providers":["twitch"],"note":"kept"}'::jsonb, 'the list of providers follows and nothing else changes');
select results_eq($$select provider_id from auth.identities where user_id = '5a000000-0000-4000-8000-0000000000b1'$$,
  array['500000000000000002'], 'the last sign-in method stays');
select results_eq($$select provider_id from auth.identities where user_id = '5a000000-0000-4000-8000-0000000000c1' order by 1$$,
  array['500000000000000003', '5a00003'], 'another account keeps both of its sign-ins');
select is((select raw_app_meta_data -> 'providers' from auth.users where id = '5a000000-0000-4000-8000-0000000000c1'),
  '["twitch", "discord"]'::jsonb, 'and its list of providers');
select isnt_empty($$select 1 from public.integrations_twitch where user_id = '5a000000-0000-4000-8000-0000000000a1' and twitch_user_id = '5a00001'$$,
  'the channel is untouched');

select ok(not has_function_privilege('anon', 'public.admin_remove_discord_sign_in(uuid)', 'execute'), 'anon cannot call it');
select ok(not has_function_privilege('authenticated', 'public.admin_remove_discord_sign_in(uuid)', 'execute'), 'a signed-in user cannot call it');
select ok(has_function_privilege('service_role', 'public.admin_remove_discord_sign_in(uuid)', 'execute'), 'the service role can');
select ok(has_table_privilege('postgres', 'auth.identities', 'delete') and has_table_privilege('postgres', 'auth.users', 'update'),
  'its owner may change the auth rows');

select * from finish();
rollback;
