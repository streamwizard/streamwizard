-- Covers the foreign key on discord_tickets(form_user_id): deleting an account looks it up.
-- In a file of its own, because CONCURRENTLY can't run together with other statements.
CREATE INDEX CONCURRENTLY discord_tickets_form_user_id_idx ON public.discord_tickets (form_user_id) WHERE form_user_id IS NOT NULL;
