-- SWIRL-410: a feed is named after its ingest key (ingest_output_keys.key_id ->
-- ingest_stream_keys.label). The output key's own label was always "OBS output".
ALTER TABLE public.ingest_output_keys DROP COLUMN label;
