-- SW-540. CONCURRENTLY can't run in a transaction or a multi-statement
-- migration (the CLI pipelines a file), so each index change is its own file.
-- Covers the foreign key on discord_ticket_answers(field_id): parent deletes and joins.
CREATE INDEX CONCURRENTLY discord_ticket_answers_field_id_idx ON public.discord_ticket_answers (field_id);
