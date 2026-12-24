-- A Discord link counts once the browser that started it finishes it
-- (20270226210000). Until then that Discord doesn't sign in, and after five
-- minutes it comes off the account. A Discord from before counts as it is.
-- Run: supabase test db --local
begin;
create extension if not exists pgtap with schema extensions;
select plan(65);

-- Accounts A, B and C, made with Twitch.
insert into auth.users (id, email, raw_app_meta_data, raw_user_meta_data)
  select ('84000000-0000-4000-8000-0000000000' || n)::uuid, n || '@finish.test', '{"provider":"twitch","providers":["twitch"],"note":"kept"}',
    jsonb_build_object('provider_id', '9840' || n, 'nickname', 'finish_' || n)
  from unnest(array['a1', 'b1', 'c1']) n;
insert into auth.identities (provider_id, user_id, provider, created_at, identity_data)
  select '9840' || n, ('84000000-0000-4000-8000-0000000000' || n)::uuid, 'twitch', now() - interval '1 day',
    jsonb_build_object('sub', '9840' || n, 'provider_id', '9840' || n, 'nickname', 'finish_' || n)
  from unnest(array['a1', 'b1', 'c1']) n;

create function pg_temp.account(p text) returns uuid
language sql as $f$ select ('84000000-0000-4000-8000-0000000000' || p)::uuid $f$;
create function pg_temp.discord(p text) returns text
language sql as $f$ select '9840000000000000' || p $f$;
-- What Supabase Auth writes when a Discord account is approved for an account.
create function pg_temp.approve(p_account text, p_discord text, p_ago interval default '0') returns void
language sql as $f$
  insert into auth.identities (provider_id, user_id, provider, created_at, identity_data)
    values (pg_temp.discord(p_discord), pg_temp.account(p_account), 'discord', now() - p_ago,
      jsonb_build_object('sub', pg_temp.discord(p_discord), 'full_name', 'discord_' || p_discord));
  update auth.users set raw_app_meta_data = raw_app_meta_data || '{"providers":["twitch","discord"]}' where id = pg_temp.account(p_account);
$f$;
-- What it writes when that Discord signs in: the claims replace what is there.
create function pg_temp.sign_in(p_discord text) returns void
language sql as $f$
  update auth.identities set last_sign_in_at = now(),
      identity_data = jsonb_build_object('sub', provider_id, 'full_name', 'discord_' || p_discord)
    where provider_id = pg_temp.discord(p_discord)
$f$;
-- One from before this rule: without the mark.
create function pg_temp.approved_before(p_account text, p_discord text) returns void
language sql as $f$
  select pg_temp.approve(p_account, p_discord, '1 year');
  update auth.identities set identity_data = identity_data || '{"link_finished": true}' where provider_id = pg_temp.discord(p_discord);
  update auth.identities set identity_data = identity_data - 'link_finished' where provider_id = pg_temp.discord(p_discord);
$f$;
create function pg_temp.discords(p_account text) returns text[]
language sql as $f$
  select coalesce(array_agg(right(provider_id, 2) order by provider_id), '{}') from auth.identities
    where user_id = pg_temp.account(p_account) and provider = 'discord'
$f$;
create function pg_temp.linked(p_account text) returns text
language sql as $f$ select discord_username from public.integrations_discord where user_id = pg_temp.account(p_account) $f$;
grant execute on all functions in schema pg_temp to authenticated, service_role;

-- Approved, not finished -----------------------------------------------------------
select lives_ok($$select pg_temp.approve('a1', '01')$$, 'an account starts a link and it is approved at Discord');
select throws_ok($$select pg_temp.sign_in('01')$$, 'P0001', 'unfinished_link', 'that Discord does not sign in yet');
select is(pg_temp.linked('a1'), null, 'and it is not linked');

-- Finished by the web app -----------------------------------------------------------
set local role service_role;
select throws_ok($$select public.finish_discord_link(pg_temp.account('b1'), pg_temp.discord('01'))$$, '42501', null,
  'another account cannot finish it');
select throws_ok($$select public.finish_discord_link(pg_temp.account('a1'), pg_temp.discord('99'))$$, '42501', null,
  'a Discord that was not approved for the account is refused');
reset role;
select pg_temp.approve('a1', '02');
set local role service_role;
select lives_ok($$select public.finish_discord_link(pg_temp.account('a1'), pg_temp.discord('01'))$$, 'the service role finishes a link');
reset role;
select is(pg_temp.linked('a1'), 'discord_01', 'the account is linked to that Discord');
select throws_ok($$select pg_temp.sign_in('02')$$, 'P0001', 'unfinished_link', 'another one approved for the account stays unfinished');
select lives_ok($$select pg_temp.sign_in('01')$$, 'the finished one signs in');
select lives_ok($$select pg_temp.sign_in('01')$$, 'and signs in again');
select lives_ok($$select public.finish_discord_link(pg_temp.account('a1'), pg_temp.discord('01'))$$, 'finishing it twice changes nothing');
select is(pg_temp.linked('a1'), 'discord_01', 'and it is still linked');
select lives_ok($$select public.finish_discord_link(pg_temp.account('a1'), pg_temp.discord('02'))$$, 'the account can finish another Discord');
select is(pg_temp.linked('a1'), 'discord_02', 'which is then the linked one');

-- A Discord whose row another account still has, and one without a name.
delete from auth.identities where provider_id = pg_temp.discord('02');
select pg_temp.approve('b1', '02');
select throws_ok($$select public.finish_discord_link(pg_temp.account('b1'), pg_temp.discord('02'))$$, '23505', null,
  'a Discord that is linked to another account cannot be finished');
select throws_ok($$select pg_temp.sign_in('02')$$, 'P0001', 'unfinished_link', 'and stays unfinished');
insert into auth.identities (provider_id, user_id, provider, identity_data)
  values (pg_temp.discord('03'), pg_temp.account('b1'), 'discord', '{"sub":"3"}');
select throws_ok($$select public.finish_discord_link(pg_temp.account('b1'), pg_temp.discord('03'))$$, '22023', null,
  'nor can one without a name');
delete from auth.identities where user_id = pg_temp.account('b1') and provider = 'discord';

-- Removed after five minutes -----------------------------------------------------------
select pg_temp.approve('b1', '11', '4 minutes 50 seconds');
select is(public.remove_unfinished_discord_links(), 0, 'a link that can still be finished stays');
select is(pg_temp.discords('b1'), array['11'], 'on its account');
update auth.identities set created_at = now() - interval '5 minutes 1 second' where provider_id = pg_temp.discord('11');
select throws_ok($$insert into auth.identities (provider_id, user_id, provider, identity_data)
  values (pg_temp.discord('11'), pg_temp.account('c1'), 'discord', '{"sub":"11"}')$$, '23505', null, 'a Discord is on one account at a time');
select pg_temp.approved_before('c1', '12');
select pg_temp.approve('a1', '13', '1 hour');
select public.finish_discord_link(pg_temp.account('a1'), pg_temp.discord('13'));
select is(public.remove_unfinished_discord_links(), 1, 'after five minutes an unfinished one is removed');
select is(pg_temp.discords('b1'), '{}', 'from its account');
select is((select raw_app_meta_data from auth.users where id = pg_temp.account('b1')),
  '{"provider":"twitch","providers":["twitch"],"note":"kept"}'::jsonb, 'whose list of providers follows, and nothing else on it');
select is(pg_temp.discords('a1'), array['01', '13'], 'finished ones stay');
select is(pg_temp.discords('c1'), array['12'], 'and so does one from before');
select is((select raw_app_meta_data -> 'providers' from auth.users where id = pg_temp.account('c1')), '["twitch", "discord"]'::jsonb,
  'with its account as it was');
select is(public.remove_unfinished_discord_links(), 0, 'a second run finds nothing');
select lives_ok($$select pg_temp.approve('c1', '11')$$, 'the removed Discord can be approved for another account');
select lives_ok($$select public.finish_discord_link(pg_temp.account('c1'), pg_temp.discord('11'))$$, 'and finished there');
select is(pg_temp.linked('c1'), 'discord_11', 'so that one is linked');

-- A ban lists the sign-ins of the account.
select pg_temp.approve('b1', '21', '1 hour');
insert into public.banned_accounts (user_id, twitch_user_id, reason) values
  (pg_temp.account('b1'), '9840b1', 'Spam'), (pg_temp.account('a1'), '9840a1', 'Spam');
select public.remove_unfinished_discord_links();
select results_eq($$select b.twitch_user_id, bi.provider_id from public.banned_identities bi join public.banned_accounts b on b.id = bi.ban_id
    where b.twitch_user_id like '9840%' order by 1, 2$$,
  $$values ('9840a1', '984000000000000001'), ('9840a1', '984000000000000013'), ('9840a1', '9840a1'), ('9840b1', '9840b1')$$,
  'an unfinished Discord leaves the ban record with the account, finished ones stay on it');
create function pg_temp.on_a_ban(p_discord text) returns boolean
language sql as $f$ select exists (select 1 from public.banned_identities where provider = 'discord' and provider_id = pg_temp.discord(p_discord)) $f$;
select pg_temp.approve('b1', '22');
select ok(not pg_temp.on_a_ban('22'), 'one that is approved after the ban isn''t on the record');
select public.start_discord_link(pg_temp.account('b1'));
select lives_ok($$select pg_temp.approve('c1', '22')$$, 'and can be approved for another account when a new link takes it off');
select pg_temp.approve('b1', '23');
select public.finish_discord_link(pg_temp.account('b1'), pg_temp.discord('23'));
select ok(pg_temp.on_a_ban('23'), 'it joins the record when its link is finished');
delete from auth.identities where provider_id = pg_temp.discord('23');
select pg_temp.approve('b1', '23', '1 hour');
select public.remove_unfinished_discord_links();
select is(pg_temp.discords('b1'), '{}', 'linked again and not finished, it comes off the account');
select ok(pg_temp.on_a_ban('23'), 'but not off the record');
select throws_ok($$select pg_temp.approve('c1', '23')$$, 'P0001', 'account banned', 'so another account can''t link it');
select pg_temp.approve('b1', '24');
delete from auth.users where id = pg_temp.account('b1');
select lives_ok($$select pg_temp.approve('c1', '24')$$, 'one that is unfinished when the account is deleted is free as well');
delete from public.banned_accounts where twitch_user_id like '9840%';
delete from auth.identities where user_id = pg_temp.account('c1') and provider_id in (pg_temp.discord('22'), pg_temp.discord('24'));
insert into auth.users (id, email, raw_app_meta_data, raw_user_meta_data)
  values (pg_temp.account('b1'), 'b1@finish.test', '{"provider":"twitch","providers":["twitch"],"note":"kept"}', '{"provider_id":"9840b1","nickname":"finish_b1"}');
insert into auth.identities (provider_id, user_id, provider, created_at, identity_data)
  values ('9840b1', pg_temp.account('b1'), 'twitch', now() - interval '1 day', '{"sub":"9840b1","provider_id":"9840b1","nickname":"finish_b1"}');

-- The email address comes when the link is finished ------------------------------------------
insert into auth.identities (provider_id, user_id, provider, identity_data)
  select pg_temp.discord(n), pg_temp.account('b1'), 'discord',
    jsonb_build_object('sub', n, 'full_name', 'discord_' || n, 'email', 'd' || n || '@finish.test', 'email_verified', n = '35')
  from unnest(array['35', '36']) n;
select is((select identity_data from auth.identities where provider_id = pg_temp.discord('35')),
  '{"sub":"35","full_name":"discord_35","email_verified":true,"link_finished":false}'::jsonb, 'an unfinished Discord has no email address');
select public.finish_discord_link(pg_temp.account('b1'), pg_temp.discord(n), 'D' || n || '@finish.test') from unnest(array['35', '36']) n;
select is((select email from auth.identities where provider_id = pg_temp.discord('35')), 'd35@finish.test', 'a finished one has the one Discord gave for the link');
select is((select email from auth.identities where provider_id = pg_temp.discord('36')), null, 'unless Discord hasn''t confirmed it');
delete from auth.identities where provider_id = pg_temp.discord('36');
delete from auth.identities where provider_id = pg_temp.discord('35');
delete from public.integrations_discord where user_id = pg_temp.account('b1');

-- A new link takes off what an earlier try left behind ---------------------------------------
select pg_temp.approve('b1', '41');
select pg_temp.approved_before('b1', '42');
select pg_temp.approve('c1', '43');
set local role service_role;
select lives_ok($$select public.start_discord_link(pg_temp.account('b1'))$$, 'an account starts a new link');
reset role;
select is(pg_temp.discords('b1'), '{}', 'without a linked Discord nothing is left of earlier tries');
select is((select raw_app_meta_data from auth.users where id = pg_temp.account('b1')),
  '{"provider":"twitch","providers":["twitch"],"note":"kept"}'::jsonb, 'nor in its list of providers');
select ok(pg_temp.discords('c1') @> array['43'], 'other accounts keep theirs');
select lives_ok($$select pg_temp.approve('b1', '41')$$, 'the same Discord can be approved again');
select public.finish_discord_link(pg_temp.account('b1'), pg_temp.discord('41'));
select pg_temp.approve('b1', '42');
select public.start_discord_link(pg_temp.account('b1'));
select is(pg_temp.discords('b1'), array['41'], 'the linked Discord stays when a new link starts, an unfinished one doesn''t');
select is(pg_temp.linked('b1'), 'discord_41', 'and it stays linked');
select is((select raw_app_meta_data -> 'providers' from auth.users where id = pg_temp.account('b1')), '["twitch", "discord"]'::jsonb,
  'with Discord in the list of providers');

-- An account that began with Discord: here its Twitch and its channel come off again.
insert into auth.users (id, email, raw_app_meta_data) values (pg_temp.account('d1'), 'd1@finish.test', '{"provider":"discord","providers":["discord"]}');
insert into auth.identities (provider_id, user_id, provider, identity_data)
  values ('d1@finish.test', pg_temp.account('d1'), 'email', '{"sub":"d1"}'), ('9840d1', pg_temp.account('d1'), 'twitch', '{"sub":"9840d1","provider_id":"9840d1","nickname":"finish_d1"}');
select pg_temp.approved_before('d1', '51');
delete from public.integrations_twitch where user_id = pg_temp.account('d1');
delete from auth.identities where provider_id = '9840d1';
select public.start_discord_link(pg_temp.account('d1'));
select is(pg_temp.discords('d1'), array['51'], 'an account without Twitch keeps its Discord');
select lives_ok($$select pg_temp.sign_in('51')$$, 'and signs in with it');

-- One from before the rule ----------------------------------------------------------------
select lives_ok($$select pg_temp.sign_in('12')$$, 'a Discord from before signs in without being finished');
delete from auth.identities where provider_id = pg_temp.discord('12');
select lives_ok($$select pg_temp.approve('c1', '12')$$, 'it can be removed and approved again');
select throws_ok($$select pg_temp.sign_in('12')$$, 'P0001', 'unfinished_link', 'and then has to be finished like any other');

-- The previous web app, with the user's session ---------------------------------------------
-- The first day of 20270226210000, also when this database is older than that.
create or replace function public.previous_web_app_finishes_links() returns boolean
  language sql stable set search_path = '' as 'select true';
select pg_temp.approve('b1', '31');
select pg_temp.approve('b1', '32');
select pg_temp.approved_before('b1', '33');
set local role authenticated;
set local "request.jwt.claims" to '{"sub":"84000000-0000-4000-8000-0000000000b1","role":"authenticated","aal":"aal1"}';
select throws_ok($$select public.finish_discord_link('84000000-0000-4000-8000-0000000000b1', '984000000000000031')$$, '42501', null,
  'a signed-in user cannot call the web app''s function');
select lives_ok($$select public.link_discord_integration('984000000000000031')$$, 'in the first day the previous web app finishes its links');
reset role;
select lives_ok($$select pg_temp.sign_in('31')$$, 'and that Discord signs in');
create or replace function public.previous_web_app_finishes_links() returns boolean
  language sql stable set search_path = '' as 'select false';
set local role authenticated;
select throws_ok($$select public.link_discord_integration('984000000000000032')$$, '42501', 'unfinished_link', 'after that day it can''t');
select throws_ok($$select public.link_discord_integration('984000000000000032', 'x', null, null)$$, '42501', 'unfinished_link',
  'nor through the older function');
select throws_ok($$select public.link_discord_integration('984000000000000099')$$, '42501', 'unfinished_link', 'nor one that is not on the account');
select lives_ok($$select public.link_discord_integration('984000000000000031')$$, 'a finished one can still be linked');
select lives_ok($$select public.link_discord_integration('984000000000000033')$$, 'and so can one from before');
reset role;

-- Who may do what ---------------------------------------------------------------------------
select is_empty($$select r, f from unnest(array['anon', 'authenticated']) r, unnest(array['mark_new_discord_link()', 'refuse_unfinished_discord_link()',
    'finish_discord_link(uuid, text, text)', 'start_discord_link(uuid)', 'refresh_sign_in_providers(uuid[])', 'previous_web_app_finishes_links()', 'remove_unfinished_discord_links()']) f
    where has_function_privilege(r, 'public.' || f, 'execute')$$, 'users can call none of the new functions');
select ok(not has_function_privilege('service_role', 'public.remove_unfinished_discord_links()', 'execute'), 'only the scheduled job removes links');
select results_eq($$select schedule, command from cron.job where jobname = 'remove-unfinished-discord-links'$$,
  $$values ('* * * * *', ' SELECT public.remove_unfinished_discord_links(); ')$$, 'which runs every minute');

select * from finish();
rollback;
