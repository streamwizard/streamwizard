-- The rules on a streamer's Welcome page, and a role for new members that waits
-- until they press "I agree" under them.
--
-- The bot adds that button itself when it posts the message, so it isn't in the
-- design. Without rules_message_id nobody could press it: the role then goes to
-- everybody who joins, whatever join_role_after_rules says. So deleting the
-- message never leaves new members without their role.

SET lock_timeout = '10s';

ALTER TABLE public.discord_server_settings
  ADD COLUMN IF NOT EXISTS rules_message_id uuid REFERENCES public.discord_built_messages (id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS join_role_after_rules boolean NOT NULL DEFAULT false,
  -- Null: "I agree". 80 is what Discord takes on a button.
  ADD COLUMN IF NOT EXISTS rules_button_text text CHECK (char_length(btrim(rules_button_text)) BETWEEN 1 AND 80);

CREATE INDEX IF NOT EXISTS discord_server_settings_rules_message_id_idx
  ON public.discord_server_settings (rules_message_id) WHERE rules_message_id IS NOT NULL;

RESET lock_timeout;
