import { ChannelPointsCustomRewardRedemptionAddEventSchema } from "@repo/schemas/eventsub/channel-points";
import { ChannelChatMessageEventSchema } from "@repo/schemas/eventsub/chat";
import type { HandlerRegistry } from "./eventHandler";
import { redeemRewardRoles } from "../modules/reward-roles/redeem";
import { handleChatMessage } from "./eventsub/handleChatMessage";

export const registerTwitchHandlers = (handlers: HandlerRegistry) => {
  handlers.registerTwitchHandler(
    "channel.chat.message",
    async (event, context) => {
      await handleChatMessage(event, context.twitchApi);
    },
    ChannelChatMessageEventSchema,
  );
  handlers.registerTwitchHandler(
    "channel.channel_points_custom_reward_redemption.add",
    (event) => redeemRewardRoles(event),
    ChannelPointsCustomRewardRedemptionAddEventSchema,
  );
};
