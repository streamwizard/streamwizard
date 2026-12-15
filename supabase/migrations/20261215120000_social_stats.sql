-- Daily stats for StreamWizard's own social channels (YouTube first, then
-- Instagram and TikTok), pulled by rest-api's social-stats sync.
--
-- These are the company's own channel numbers, not user data: no account
-- ids, nothing personal. The tables are written only by the service role
-- (RLS on, no policies, nothing for anon or authenticated). The analytics
-- views at the bottom expose them to analytics_reader, so the PostHog
-- warehouse can put them next to sign-ups.
--
-- Two kinds of numbers:
--   - Activity per day (views, watch time, subscribers gained on that day),
--     reported by the platform's analytics API. These settle a few days late,
--     so every sync re-pulls a window of recent days and overwrites them.
--   - Running totals (subscribers, lifetime views per video) as the sync saw
--     them that day. Growth per day is the difference between two days.

-- Activity per channel per day.
create table if not exists public.social_channel_days (
  platform text not null constraint social_channel_days_platform_check
    check (platform in ('youtube', 'instagram', 'tiktok')),
  channel_id text not null,
  day date not null,
  views bigint,
  watch_minutes bigint,
  avg_view_duration_seconds integer,
  followers_gained integer,
  followers_lost integer,
  likes integer,
  comments integer,
  shares integer,
  synced_at timestamptz not null default now(),
  primary key (platform, channel_id, day)
);

-- Running totals per channel, one row per day the sync ran (the last run of
-- the day wins).
create table if not exists public.social_channel_snapshots (
  platform text not null constraint social_channel_snapshots_platform_check
    check (platform in ('youtube', 'instagram', 'tiktok')),
  channel_id text not null,
  day date not null,
  channel_name text not null,
  followers bigint,
  total_views bigint,
  post_count integer,
  synced_at timestamptz not null default now(),
  primary key (platform, channel_id, day)
);

-- Where views came from per day (YouTube traffic source types: search,
-- suggested videos, Shorts feed, external, ...).
create table if not exists public.social_traffic_days (
  platform text not null constraint social_traffic_days_platform_check
    check (platform in ('youtube', 'instagram', 'tiktok')),
  channel_id text not null,
  day date not null,
  source text not null,
  views bigint not null default 0,
  watch_minutes bigint,
  synced_at timestamptz not null default now(),
  primary key (platform, channel_id, day, source)
);

-- One row per published video or post.
create table if not exists public.social_posts (
  platform text not null constraint social_posts_platform_check
    check (platform in ('youtube', 'instagram', 'tiktok')),
  post_id text not null,
  channel_id text not null,
  title text not null default '',
  published_at timestamptz,
  duration_seconds integer,
  url text not null,
  synced_at timestamptz not null default now(),
  primary key (platform, post_id)
);

create index if not exists social_posts_channel_id_idx on public.social_posts (platform, channel_id);

-- Lifetime counts per post as the sync saw them that day.
create table if not exists public.social_post_snapshots (
  platform text not null,
  post_id text not null,
  day date not null,
  views bigint,
  likes bigint,
  comments bigint,
  shares bigint,
  synced_at timestamptz not null default now(),
  primary key (platform, post_id, day),
  constraint social_post_snapshots_post_fkey foreign key (platform, post_id)
    references public.social_posts (platform, post_id) on delete cascade
);

-- Service role only.
alter table public.social_channel_days enable row level security;
alter table public.social_channel_snapshots enable row level security;
alter table public.social_traffic_days enable row level security;
alter table public.social_posts enable row level security;
alter table public.social_post_snapshots enable row level security;

revoke all on
  public.social_channel_days,
  public.social_channel_snapshots,
  public.social_traffic_days,
  public.social_posts,
  public.social_post_snapshots
from anon, authenticated;

-- The warehouse copies: numbers and ids only. Titles and channel names are
-- free text, which the analytics views leave behind (database-migrations.md);
-- join on post_id and url instead.

create or replace view analytics.social_channel_days
with (security_invoker = false) as
select platform, channel_id, day, views, watch_minutes, avg_view_duration_seconds,
  followers_gained, followers_lost, likes, comments, shares
from public.social_channel_days;

create or replace view analytics.social_channel_snapshots
with (security_invoker = false) as
select platform, channel_id, day, followers, total_views, post_count
from public.social_channel_snapshots;

create or replace view analytics.social_traffic_days
with (security_invoker = false) as
select platform, channel_id, day, source, views, watch_minutes
from public.social_traffic_days;

create or replace view analytics.social_posts
with (security_invoker = false) as
select platform, post_id, channel_id, published_at, duration_seconds, url
from public.social_posts;

create or replace view analytics.social_post_snapshots
with (security_invoker = false) as
select platform, post_id, day, views, likes, comments, shares
from public.social_post_snapshots;

-- The default privileges from 20261009120000 already cover these; the
-- explicit grant keeps this file correct on its own.
grant select on
  analytics.social_channel_days,
  analytics.social_channel_snapshots,
  analytics.social_traffic_days,
  analytics.social_posts,
  analytics.social_post_snapshots
to analytics_reader;
