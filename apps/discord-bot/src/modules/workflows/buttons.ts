import type { ButtonInteraction } from "discord.js";
import { parseWorkflowButtonId } from "@repo/discord-message";
import { supabase } from "@repo/supabase";
import { listOpenWorkflowWaits } from "@repo/supabase/queries/workflows/waits";
import { sameButton } from "@repo/workflows/catalog/discord-fields";
import { buttonClicked } from "@repo/workflows/events/discord";
import type { NeutralEventOf } from "@repo/workflows/events/types";
import { BUTTON_EVENT, waitMatches, WaitMatchSchema } from "@repo/workflows/waits/waits";
import { atMost } from "@/lib/at-most";
import { answer, tell, TRY_LATER } from "@/modules/interactions/answers";
import { getServerAccess } from "@/modules/servers/access";
import { handIn, keepOpenFor, reportWorkflowError } from "./hand-in";
import { happenedIn, tellMore } from "./interaction";
import { personMay, serverMay } from "./limits";
import { knownTriggers, triggersIn } from "./live-triggers";
import { workflowServer } from "./server";

// A press on a workflow button: one in a message the streamer designed, or one
// that a workflow sent. Both start the workflows with that button's name, and
// the second kind can also be what a running workflow waits for.

/** Switched off, over, or never set up. */
export const NOTHING_BEHIND = "This button doesn't do anything right now.";
const TOO_MANY = "That's a lot of presses. Try again in a minute.";

/** Every button of this kind, also one with an id that is broken: it gets an answer too. */
export const isWorkflowButton = (customId: string): boolean => customId.startsWith("wf:");

// A crowd presses at once, and each press is a question to the database.
const tenLooksAtOnce = atMost(10);

/** Whether a run may be waiting for this press. When that can't be read it may be, and the engine finds out. */
async function mayBeWaitedFor(userId: string, event: NeutralEventOf<typeof BUTTON_EVENT>): Promise<boolean> {
  try {
    const waits = await tenLooksAtOnce(() => listOpenWorkflowWaits(supabase, userId, BUTTON_EVENT, event.data.member.id));
    return waits.some(({ match }) => {
      const parsed = WaitMatchSchema.safeParse(match);
      return parsed.success && waitMatches(parsed.data, event);
    });
  } catch (error) {
    reportWorkflowError(error, "waiting runs", event.data.server.id);
    return true;
  }
}

export const pressWorkflowButton = (interaction: ButtonInteraction): Promise<void> => keepOpenFor(press(interaction));

async function press(interaction: ButtonInteraction): Promise<void> {
  const { customId, guildId } = interaction;
  const button = parseWorkflowButtonId(customId);
  const server = guildId === null ? null : workflowServer(guildId, await getServerAccess(guildId));
  if (!button || !server || !interaction.inCachedGuild()) return tell(interaction, NOTHING_BEHIND);
  if (!personMay(server.guild.id, interaction.user.id)) return tell(interaction, TOO_MANY);
  if (!serverMay(server.guild.id, BUTTON_EVENT)) return tell(interaction, TRY_LATER);

  const answered = await answer(() => interaction.deferUpdate());
  if (answered === "too_late") return;
  // Two copies of the bot during a deploy: only the one that answered says something more.
  const say = async (content: string) => (answered === "yes" ? tellMore(interaction, content) : undefined);

  const event = buttonClicked({ ...happenedIn(server, interaction), messageId: interaction.message.id, button: button.name });
  const starts = triggersIn(server, await knownTriggers(), BUTTON_EVENT).some(({ config }) => sameButton(config.buttonName, button.name));
  if (!starts && !(await mayBeWaitedFor(server.userId, event))) return say(NOTHING_BEHIND);
  if (!(await handIn(server, event))) await say(TRY_LATER);
}
