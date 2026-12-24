import { handOver } from "../../lib/voice/actions";
import { reasonFor, targetCheck, voiceCommand, voiceCommandData } from "../../lib/voice/command";
import { targetRefusal } from "../../lib/voice/rules";

export default voiceCommand({
  data: voiceCommandData("voice-transfer", "Transfer ownership of the temporary voice channel").addUserOption((opt) =>
    opt.setName("member").setDescription("The new owner. They need to be in the channel.").setRequired(true),
  ),
  ownerOnly: true,
  async run(ctx) {
    const user = ctx.interaction.options.getUser("member", true);
    const refusal = targetRefusal("transfer", ctx.temp, targetCheck(ctx, user, ctx.interaction.options.getMember("member")));
    if (refusal) return refusal;

    // The previous owner stays in as a guest when the channel is locked or
    // hidden. That's the actor, unless staff moved someone else's channel.
    const transferred = await handOver(ctx, user.id, { add: [ctx.temp.ownerId], reason: reasonFor(ctx, "Ownership transferred") });
    return transferred ? `${user} owns this channel now.` : `${user} already owns a channel. One channel each.`;
  },
});
