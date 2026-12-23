-- A user who disconnects StreamWizard on Twitch keeps the account for 7 more
-- days. rest-api records the disconnect here (user.authorization.revoke), and
-- its twitch-disconnects job sends an email, waits, asks Twitch and the
-- sign-in account once more, and then runs the normal account deletion.
--
-- The row goes with the sign-in account, not with delete_user_data: when a
-- deletion stops halfway, the next run of the job still finds it.

-- Service-role only: RLS on, no policies, no grants to anon/authenticated.
create table public.twitch_disconnects (
  user_id uuid primary key references auth.users (id) on delete cascade,
  -- When Twitch first reported it. A sign-in after this keeps the account.
  disconnected_at timestamptz not null,
  -- When the email provider accepted the email. Null: not told yet, so nothing
  -- may be deleted.
  notified_at timestamptz,
  -- When the account goes if they don't come back. Set together with
  -- notified_at and never earlier than 7 days after it.
  deletion_due_at timestamptz,
  created_at timestamptz not null default now(),
  constraint twitch_disconnects_notified_check check ((notified_at is null) = (deletion_due_at is null)),
  constraint twitch_disconnects_notice_check check (deletion_due_at >= notified_at + interval '7 days')
);

comment on table public.twitch_disconnects is
  'Users who disconnected StreamWizard on Twitch and whose account waits to be deleted. Written by rest-api.';

alter table public.twitch_disconnects enable row level security;
revoke all on public.twitch_disconnects from anon, authenticated;
grant select, insert, update, delete on public.twitch_disconnects to service_role;
