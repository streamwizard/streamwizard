-- The waiting time after a Twitch disconnect (20270224100100): never shorter
-- than 7 days after the email, one account's row says nothing about another's,
-- and only the service role reaches it.
-- Run: supabase test db --local
begin;
create extension if not exists pgtap with schema extensions;
select plan(9);

insert into auth.users (id, email, raw_app_meta_data, raw_user_meta_data) values
  ('7d000000-0000-4000-8000-000000000001', 'disconnect-1@test.local', '{"provider":"twitch"}', '{"provider_id":"7d00001","nickname":"disconnect_one"}'),
  ('7d000000-0000-4000-8000-000000000002', 'disconnect-2@test.local', '{"provider":"twitch"}', '{"provider_id":"7d00002","nickname":"disconnect_two"}');

select ok(relrowsecurity, 'row level security is on') from pg_class where oid = 'public.twitch_disconnects'::regclass;

insert into public.twitch_disconnects (user_id, disconnected_at) values
  ('7d000000-0000-4000-8000-000000000001', now() - interval '8 days'),
  ('7d000000-0000-4000-8000-000000000002', now() - interval '8 days');

select throws_ok(
  $$update public.twitch_disconnects set deletion_due_at = now() where user_id = '7d000000-0000-4000-8000-000000000001'$$,
  '23514', null, 'no due date without an email');
select throws_ok(
  $$update public.twitch_disconnects set notified_at = now(), deletion_due_at = now() + interval '6 days'
    where user_id = '7d000000-0000-4000-8000-000000000001'$$,
  '23514', null, 'the wait is never shorter than 7 days after the email');
select lives_ok(
  $$update public.twitch_disconnects set notified_at = now(), deletion_due_at = now() + interval '7 days'
    where user_id = '7d000000-0000-4000-8000-000000000001'$$,
  'an email with 7 days is fine');

-- The data deletion leaves the row, so a deletion that stops there is found again.
select public.delete_user_data_by_user_id('7d000000-0000-4000-8000-000000000001', 'twitch_revoked');
select isnt_empty(
  $$select 1 from public.twitch_disconnects where user_id = '7d000000-0000-4000-8000-000000000001'$$,
  'the row stays until the sign-in account is gone');

delete from auth.users where id = '7d000000-0000-4000-8000-000000000001';
select results_eq(
  $$select user_id from public.twitch_disconnects$$,
  $$values ('7d000000-0000-4000-8000-000000000002'::uuid)$$,
  'it goes with the sign-in account, and another account keeps its own');
select isnt_empty(
  $$select 1 from public.integrations_twitch where user_id = '7d000000-0000-4000-8000-000000000002'$$,
  'the other account keeps its data');

set local role authenticated;
set local request.jwt.claims to '{"sub":"7d000000-0000-4000-8000-000000000002","role":"authenticated"}';
select throws_ok($$select * from public.twitch_disconnects$$, '42501', null, 'a signed-in user cannot read it');
select throws_ok(
  $$insert into public.twitch_disconnects (user_id, disconnected_at) values ('7d000000-0000-4000-8000-000000000001', now())$$,
  '42501', null, 'or write it');

select * from finish();
rollback;
