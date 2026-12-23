-- stream_events looks the caller's channel up once per statement, like the
-- other channel-keyed tables (20270114100000).
--
-- The policy called public.user_owns_channel(broadcaster_id) for every row.
-- The lookup now sits in a scalar sub-select that runs once, and the plain
-- comparison lets the index on (broadcaster_id, created_at) find the rows.
--
-- The service-role leg goes: the policy is for authenticated only, the service
-- role skips row security, and an OR next to the comparison keeps Postgres from
-- using the index.
--
-- Who sees which rows is unchanged: an account has at most one channel
-- (integrations_twitch.user_id is unique), and a caller without a channel gets
-- NULL and matches nothing.

ALTER POLICY stream_events_select ON public.stream_events
  USING (broadcaster_id = (SELECT public.jwt_broadcaster_id()));
