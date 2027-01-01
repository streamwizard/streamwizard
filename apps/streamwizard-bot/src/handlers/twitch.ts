import { ChannelPointsCustomRewardRedemptionAddEventSchema } from "@repo/schemas/eventsub/channel-points";
import { ChannelChatMessageEventSchema } from "@repo/schemas/eventsub/chat";
import type { HandlerRegistry } from "./eventHandler";
import { redeemRewardRoles } from "../modules/reward-roles/redeem";
import { handleChatCommand } from "../modules/chat-commands/handle";
import { timerChat } from "../modules/timers/chat-counter";

export const registerTwitchHandlers = (handlers: HandlerRegistry) => {
  handlers.registerTwitchHandler(
    "channel.chat.message",
    async (event, context) => {
      timerChat.count(event.broadcaster_user_id, event.chatter_user_id, event.message_id);
      await handleChatCommand(event, context.twitchApi);
    },
    ChannelChatMessageEventSchema,
  );
  handlers.registerTwitchHandler(
    "channel.channel_points_custom_reward_redemption.add",
    (event) => redeemRewardRoles(event),
    ChannelPointsCustomRewardRedemptionAddEventSchema,
  );
};
