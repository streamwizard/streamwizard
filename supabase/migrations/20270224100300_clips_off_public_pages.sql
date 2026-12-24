-- A streamer can keep their clips off our public pages. The home, clips and
-- overlays pages show the most viewed clips of connected channels; the new
-- switch in Settings → Preferences takes a channel out of all three.
-- On by default, as before.

set lock_timeout = '10s';

alter table public.user_preferences
  add column show_clips_publicly boolean not null default true;

comment on column public.user_preferences.show_clips_publicly is
  'Off keeps this channel''s clips off our public pages (get_showcase_clips).';

-- Body as in 20261222140000_clips_server_writes_only.sql, plus the switch.
create or replace function public.get_showcase_clips(
  p_limit integer default 8,
  p_per_broadcaster integer default 2
) returns table (
  twitch_clip_id text,
  title text,
  creator_name text,
  broadcaster_name text,
  view_count integer,
  duration numeric,
  thumbnail_url text,
  url text,
  embed_url text,
  created_at_twitch timestamp with time zone,
  game_id text
)
language sql stable
set search_path = ''
as $$
  select twitch_clip_id, title, creator_name, broadcaster_name, view_count, duration, thumbnail_url, url, embed_url, created_at_twitch, game_id
  from (
    select
      c.twitch_clip_id,
      c.title,
      c.creator_name,
      c.broadcaster_name,
      c.view_count,
      c.duration,
      c.thumbnail_url,
      c.url,
      c.embed_url,
      c.created_at_twitch,
      c.game_id,
      pg_catalog.row_number() over (
        partition by c.broadcaster_id
        order by c.view_count desc, c.created_at_twitch desc
      ) as rn
    from public.clips c
    where c.thumbnail_url is not null
      and c.view_count >= 5
      and pg_catalog.length(pg_catalog.btrim(c.title)) between 4 and 80
      and exists (
        select 1 from public.integrations_twitch it
        where it.user_id = c.user_id and it.twitch_user_id = c.broadcaster_id
      )
      and not exists (
        select 1 from public.user_preferences p
        where p.user_id = c.user_id and not p.show_clips_publicly
      )
      and c.url ~ '^https://(www\.|clips\.)?twitch\.tv/'
      and (c.embed_url is null or c.embed_url ~ '^https://clips\.twitch\.tv/embed\?')
      and c.thumbnail_url ~ '^https://(static-cdn\.jtvnw\.net|vod-secure\.twitch\.tv|clips-media-assets2\.twitch\.tv)/'
  ) ranked
  where rn <= greatest(1, least(p_per_broadcaster, 5))
  order by view_count desc
  limit greatest(1, least(p_limit, 24));
$$;

-- The pages top up a short row from a fixed list of example clips. This says
-- which of those channels switched theirs off.
create function public.get_hidden_showcase_channels(p_names text[])
returns setof text
language sql stable
set search_path = ''
as $$
  select pg_catalog.lower(it.twitch_username)
  from public.integrations_twitch it
  join public.user_preferences p on p.user_id = it.user_id
  where not p.show_clips_publicly
    and pg_catalog.lower(it.twitch_username) = any (
      select pg_catalog.lower(name) from pg_catalog.unnest(p_names) as name
    );
$$;

comment on function public.get_hidden_showcase_channels(text[]) is
  'Of these Twitch names, the ones (lower case) whose owner keeps their clips off our public pages. Service role only.';

alter function public.get_hidden_showcase_channels(text[]) owner to postgres;
revoke all on function public.get_hidden_showcase_channels(text[]) from public, anon, authenticated;
grant execute on function public.get_hidden_showcase_channels(text[]) to service_role;
