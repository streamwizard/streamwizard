-- stream_events points at a stream together with its channel
-- (20261230100100_stream_events_channel_scope.sql), which needs this key.
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS vods_stream_id_broadcaster_id_key
    ON public.vods (stream_id, broadcaster_id);
