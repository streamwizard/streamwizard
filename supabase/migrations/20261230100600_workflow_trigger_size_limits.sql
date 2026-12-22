-- Workflows: a trigger row now has a size limit, like the definitions and the
-- run rows next to it.
--
-- config is a copy of the trigger step's settings, which are part of the saved
-- definition, so it gets the definition's own limit (262144 bytes): whatever
-- fits in a definition fits here. For scale, the largest settings, a chat
-- trigger with 100 allowed and 100 blocked people, take about 21 kB.
ALTER TABLE public.workflow_triggers DROP CONSTRAINT IF EXISTS workflow_triggers_config_size_check;
ALTER TABLE public.workflow_triggers
  ADD CONSTRAINT workflow_triggers_config_size_check CHECK (pg_column_size(config) <= 262144);

-- A schedule is small (days, a time and a timezone take under 200 bytes), so
-- its limit is tighter. Measured as text, so it doesn't depend on whether a
-- stored row is compressed.
ALTER TABLE public.workflow_triggers DROP CONSTRAINT IF EXISTS workflow_triggers_schedule_config_size_check;
ALTER TABLE public.workflow_triggers
  ADD CONSTRAINT workflow_triggers_schedule_config_size_check
    CHECK (event_type <> 'schedule.time' OR octet_length(config::text) <= 4096);

-- Event types are at most 80 characters, as in workflow_waits.topic. 20 of
-- those (the most a row may list) take about 1700 bytes as an array.
ALTER TABLE public.workflow_triggers DROP CONSTRAINT IF EXISTS workflow_triggers_event_type_length_check;
ALTER TABLE public.workflow_triggers
  ADD CONSTRAINT workflow_triggers_event_type_length_check CHECK (char_length(event_type) <= 80);
ALTER TABLE public.workflow_triggers DROP CONSTRAINT IF EXISTS workflow_triggers_listens_to_size_check;
ALTER TABLE public.workflow_triggers
  ADD CONSTRAINT workflow_triggers_listens_to_size_check CHECK (pg_column_size(listens_to) <= 2048);
