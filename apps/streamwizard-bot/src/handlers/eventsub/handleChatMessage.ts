import { TwitchApi } from "@repo/twitch-api";
import { supabase } from "@repo/supabase";
import { reportError } from "@repo/sentry";
import { getEnabledCommandsByChannel } from "@repo/supabase/queries/twitch/commands";
import type { ChannelChatMessageEvent } from "@repo/schemas/eventsub/chat";
import { createCommandGate } from "@/modules/chat-commands/command-gate";
import { createCommandLookup, type MatchedCommand } from "@/functions/commandLookup";
import { resolveVariables } from "@/functions/resolveVariables";
import { recordChatCommand } from "@/functions/trackChatCommand";

const commandLookup = createCommandLookup((channelId) => getEnabledCommandsByChannel(supabase, channelId));
const commandGate = createCommandGate();

export async function handleChatMessage(message: ChannelChatMessageEvent, twitchApi: TwitchApi) {
  // split the message into parts
  const parts = message.message.text.split(" ");

  // get the command
  const command = parts[0];

  if (!command) return;

  let returnMessage: string = "";
  let action: string | null = null;
  if (command.startsWith("!")) {
    let match: MatchedCommand | null;
    try {
      match = await commandLookup.find(message.broadcaster_user_id, command);
    } catch (error) {
      reportError(error, "chat-message.load-commands", {
        broadcaster_user_id: message.broadcaster_user_id,
      });
      return;
    }

    if (!match) {
      return;
    }

    const commandData = match.data;
    // One reply per chat message, and per command and channel in its cooldown.
    if (!commandGate.allow(message.broadcaster_user_id, commandData.id, message.message_id)) return;

    recordChatCommand(message.broadcaster_user_id, match.source, command);

    returnMessage = commandData.message || "";
    action = commandData.action || "";



    const historyResults: Record<string, any> = {
      [commandData.id]: message,
    };
    const resolvedMessage = await resolveVariables(returnMessage, { twitchApi }, historyResults);


    // send the message to the broadcaster chat
    if (returnMessage) {
      await twitchApi.chat.sendMessage({
        message: resolvedMessage,
        replyToMessageId: message.message_id,
      });
    }
  }
}
