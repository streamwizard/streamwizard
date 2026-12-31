import "server-only";

import { revalidatePath } from "next/cache";
import type { BuiltMessage } from "@repo/discord-message";
import { findTextBlock, validateBoost, validateLeave, validateWelcome, withEachText, withText } from "@repo/discord-message/welcome";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { listInviteExtras } from "@repo/supabase/queries/discord/servers/invite-extras";
import { ActionError } from "@/lib/action-error";
import { discordServerPath } from "@/lib/discord/pages";
import type { DiscordMemberMessageForm } from "@/schemas/discord/welcome";
import { checkPlaceFor } from "@/server/discord/messages/checks";
import { hasOnlyOwnPictures, NOT_THEIR_PICTURE } from "@/server/discord/messages/pictures";
import { discordBot } from "@/server/discord/servers/bot";
import type { ActiveServer } from "@/server/discord/servers/page";
import { saveDiscordSettings } from "@/server/discord/servers/save-settings";
import { countSend } from "@/server/discord/servers/send-limit";

/** The messages about one member, by their switch. Their settings have the same names after it. */
const MEMBER_MESSAGES = {
  welcome: { name: "join message", validate: validateWelcome, test: (guildId: string) => discordBot.testWelcome(guildId) },
  leave: { name: "leave message", validate: validateLeave, test: (guildId: string) => discordBot.testLeave(guildId) },
  boost: { name: "boost message", validate: validateBoost, test: (guildId: string) => discordBot.testBoost(guildId) },
} as const;
type MemberMessage = keyof typeof MEMBER_MESSAGES;

export interface SavedMemberMessage {
  botKnows: boolean;
  switchedOn: boolean;
}

/** An invite link can have a text of its own. It has to fit in the new message too, or whoever joins with that link gets none. */
async function checkLinkTexts(message: BuiltMessage, server: ActiveServer["server"]): Promise<void> {
  if (!findTextBlock(message)) return;
  for (const { welcomeText, isGone, name, code } of await listInviteExtras(supabaseAdmin, server.guild_id)) {
    const [issue] = welcomeText === null || isGone ? [] : validateWelcome(withText(message, welcomeText), server.name);
    if (issue) throw new ActionError(`The welcome text of your invite link "${name ?? code}" doesn't fit in this message. ${issue.message}`);
  }
}

/**
 * Saves a message about one member and its channel. Only a channel that changed
 * is looked up at Discord: one that was deleted since shows on the page by
 * itself, and doesn't keep the text from being saved. The first channel also
 * switches it on.
 */
export async function saveMemberMessage(
  feature: MemberMessage,
  { server, settings }: ActiveServer,
  { channelId, message, texts }: DiscordMemberMessageForm,
): Promise<SavedMemberMessage> {
  const { name, validate } = MEMBER_MESSAGES[feature];
  const isOn = settings[`${feature}_enabled`];
  const savedChannelId = settings[`${feature}_channel_id`];
  for (const [index, one] of withEachText(message, texts).entries()) {
    const [issue] = validate(one, server.name);
    if (issue) throw new ActionError(index === 0 ? issue.message : `Text ${index + 1}: ${issue.message}`);
  }
  if (feature === "welcome") await checkLinkTexts(message, server);
  if (!hasOnlyOwnPictures(message, server)) throw new ActionError(NOT_THEIR_PICTURE);
  if (isOn && !channelId) throw new ActionError(`Pick a channel, or switch the ${name} off first.`);
  if (channelId && channelId !== savedChannelId) await checkPlaceFor(server, channelId, message);

  const switchedOn = channelId !== null && savedChannelId === null && !isOn;
  const { botKnows } = await saveDiscordSettings(settings, {
    [`${feature}_channel_id`]: channelId,
    [`${feature}_message`]: message,
    [`${feature}_texts`]: texts,
    ...(switchedOn ? { [`${feature}_enabled`]: true } : {}),
  });
  revalidatePath(discordServerPath(server.guild_id), "layout");
  return { botKnows, switchedOn };
}

/** Has the bot post what is saved, about the person who added the bot. It pings nobody. */
export async function testMemberMessage(feature: MemberMessage, { server, settings }: ActiveServer): Promise<object> {
  if (!settings[`${feature}_channel_id`] || !settings[`${feature}_message`]) throw new ActionError("Pick a channel and save first. Then you can send a test.");
  countSend(server.guild_id);
  const answer = await MEMBER_MESSAGES[feature].test(server.guild_id);
  if (!answer.ok) throw new ActionError(answer.error);
  return {};
}
