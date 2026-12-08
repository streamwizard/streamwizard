-- SW-540. CONCURRENTLY can't run in a transaction or a multi-statement
-- migration (the CLI pipelines a file), so each index change is its own file.
-- Label, credits and analytics reads filter broadcaster_id + event_type IN (...) and
-- order by created_at; get_label_period_leaders reads every cheer of a channel.
CREATE INDEX CONCURRENTLY stream_events_broadcaster_id_event_type_created_at_idx
  ON public.stream_events (broadcaster_id, event_type, created_at);
