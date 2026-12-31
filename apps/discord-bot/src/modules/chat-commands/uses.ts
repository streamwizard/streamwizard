import { createUseCounter } from "@repo/commands/use-counter";
import { reportError } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import { addCommandUses } from "@repo/supabase/queries/commands/command-uses";

/** How often each command is used in Discord, for the streamer's Commands page. */
export const commandUses = createUseCounter({
  save: (uses) => addCommandUses(supabase, uses),
  onError: (error) => reportError(error, "chat-commands.save-uses"),
});
