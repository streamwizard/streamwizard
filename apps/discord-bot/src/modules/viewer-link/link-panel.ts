import { supabase } from "@repo/supabase";
import { getServerSettings, updateServerSettings } from "@repo/supabase/queries/discord/servers/settings";
import { createPlacedMessage } from "@/modules/messages/placed-message";
import { viewerLinkRow } from "./link-page";

const TEXT = [
  "## Connect your Twitch account",
  "Then this server knows who you are on Twitch, and can give you roles for things like following or subscribing.",
  "Other servers you're in that use this bot, StreamWizard, can see the connection too. You can undo it any time on the same page.",
].join("\n");

/** The message with the button that connects somebody's Twitch account. The server's settings say where it is. */
export const placeLinkPanel = createPlacedMessage({
  name: "link-panel",
  message: () => ({ content: TEXT, components: [viewerLinkRow()], allowedMentions: { parse: [] } }),
  async read(guildId) {
    const settings = await getServerSettings(supabase, guildId);
    if (!settings) throw new Error("A server without settings asked for its link message");
    const { link_channel_id: channelId, link_message_id: messageId } = settings;
    return channelId && messageId ? { channelId, messageId } : null;
  },
  async save(guildId, posted) {
    const patch = { link_channel_id: posted?.channelId ?? null, link_message_id: posted?.messageId ?? null };
    if (!(await updateServerSettings(supabase, guildId, patch))) throw new Error("The server's settings are gone");
  },
});
