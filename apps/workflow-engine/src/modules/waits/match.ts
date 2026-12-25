import type { LinkedViewer, ViewerAccount } from "@repo/supabase/queries/discord/servers/viewers";
import { eventMember, eventPerson } from "@repo/workflows/events/person";
import { BUTTON_EVENT, type WaitMatch, waitMatchFor, type WaitSettings } from "@repo/workflows/waits/waits";

type WaitingRun = Parameters<typeof waitMatchFor>[1];

/** Who an account belongs to on the other platform, as far as this streamer may know. */
export type FindLinkedViewer = (account: ViewerAccount) => Promise<LinkedViewer | null>;

/**
 * What a "Wait for" step waits for, or why it can't happen to this run: the
 * step then goes on as if the time ran out. "The same person" can be known on
 * the other platform only (a chatter who has to press a button in Discord);
 * the link they made themselves then says who they are there.
 */
export async function findWaitMatch(step: WaitSettings, run: WaitingRun, linkedViewer: FindLinkedViewer): Promise<WaitMatch | { never: string }> {
  // The command stays in the step when its event is changed from chat to something else.
  const settings = step.event === "stream.chat_message" ? step : { ...step, command: "" };
  const match = waitMatchFor(settings, run);
  if (match) return match;

  const byAnyone = waitMatchFor({ ...settings, who: "anyone" }, run);
  if (!byAnyone) return { never: "There was no message with that button to wait for." };

  const inDiscord = settings.event === BUTTON_EVENT;
  const known = inDiscord ? eventPerson(run.startedBy) : eventMember(run.startedBy);
  const viewer = known && (await linkedViewer(inDiscord ? { twitchUserId: known.id } : { discordUserId: known.id }));
  if (!viewer) return { never: "They haven't connected Discord and Twitch, or they aren't in your Discord server, so we can't tell when it's them." };
  return { ...byAnyone, personId: inDiscord ? viewer.discord_user_id : viewer.twitch_user_id };
}
