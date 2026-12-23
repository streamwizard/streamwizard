-- Chat command tables: browser roles get only what the dashboard uses.
--
-- * custom_commands has no owner column, and no app reads or writes it with a
--   user session: the bot reads it with the service role. Signed-in users no
--   longer have access to it.
-- * commands: a signed-in user turns the default commands of their own channel
--   on and off. They may insert a row for a default command and change
--   `enabled`; the other columns (the custom command link included) are
--   written by the server only. The ownership policies are unchanged.
-- * A commands row points at exactly one command. NOT VALID: rows from before
--   this migration are not checked here, new and changed rows are.
--
-- Changes grants, one policy and one constraint; no rows are read or written.

SET lock_timeout = '10s';

DROP POLICY IF EXISTS "custom_commands_authenticated_read" ON public.custom_commands;
REVOKE ALL ON TABLE public.custom_commands FROM anon, authenticated;

REVOKE INSERT, UPDATE ON TABLE public.commands FROM authenticated;
GRANT INSERT (channel_id, default_command_id, enabled) ON TABLE public.commands TO authenticated;
GRANT UPDATE (enabled) ON TABLE public.commands TO authenticated;

ALTER TABLE public.commands
  ADD CONSTRAINT commands_one_target_check
  CHECK (num_nonnulls(custom_command_id, default_command_id) = 1) NOT VALID;
