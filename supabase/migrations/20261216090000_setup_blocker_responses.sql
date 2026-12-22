-- "What's kept you from getting an overlay on stream?": one question on the
-- dashboard's "Get set up" checklist for accounts that are a few days old and
-- have no overlay in OBS yet. One row per account: whether they answered,
-- what, and how often they waved the card away (it comes back once).
--
-- The chosen answer also goes to PostHog as an event, so it can be charted.
-- The free-text `details` stays here and never leaves the database: it is
-- whatever the streamer typed, and analytics events carry no personal data.
--
-- Owners read and write their own row (the web app does it as the signed-in
-- user). The row goes with the account through the users foreign key.

create table if not exists public.setup_blocker_responses (
  user_id uuid primary key references public.users (id) on delete cascade,
  answer text constraint setup_blocker_responses_answer_check check (
    answer in ('no_time', 'stuck_in_obs', 'not_obs', 'no_overlay_liked', 'not_streaming', 'just_looking', 'other')
  ),
  details text constraint setup_blocker_responses_details_check check (
    details is null or char_length(details) between 1 and 300
  ),
  answered_at timestamptz,
  dismiss_count integer not null default 0 constraint setup_blocker_responses_dismiss_count_check check (dismiss_count >= 0),
  last_dismissed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint setup_blocker_responses_answered_check check ((answer is null) = (answered_at is null))
);

alter table public.setup_blocker_responses enable row level security;

revoke all on table public.setup_blocker_responses from anon, authenticated;
grant select, insert on table public.setup_blocker_responses to authenticated;
grant update (answer, details, answered_at, dismiss_count, last_dismissed_at) on table public.setup_blocker_responses to authenticated;

drop policy if exists "setup_blocker_responses_select" on public.setup_blocker_responses;
create policy "setup_blocker_responses_select" on public.setup_blocker_responses
  as permissive for select to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "setup_blocker_responses_insert" on public.setup_blocker_responses;
create policy "setup_blocker_responses_insert" on public.setup_blocker_responses
  as permissive for insert to authenticated
  with check ((select auth.uid()) = user_id);

drop policy if exists "setup_blocker_responses_update" on public.setup_blocker_responses;
create policy "setup_blocker_responses_update" on public.setup_blocker_responses
  as permissive for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create or replace trigger setup_blocker_responses_updated_at
  before update on public.setup_blocker_responses
  for each row execute function public.update_updated_at_column();
