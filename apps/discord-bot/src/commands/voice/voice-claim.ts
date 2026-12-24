import { handOver } from "../../lib/voice/actions";
import { isVoiceStaff, reasonFor, voiceCommand, voiceCommandData } from "../../lib/voice/command";
import { claimRefusal } from "../../lib/voice/rules";
import { findOwnedChannel } from "../../lib/voice/store";

export default voiceCommand({
  data: voiceCommandData("voice-claim", "Claim ownership of the temporary voice channel"),
  ownerOnly: false,
  async run(ctx) {
    const { member, channel, temp } = ctx;
    const owned = findOwnedChannel(channel.guild.id, member.id);
    const refusal = claimRefusal({
      claimerId: member.id,
      ownerId: temp.ownerId,
      claimerInChannel: channel.members.has(member.id),
      ownerPresent: ctx.ownerPresent,
      claimerOwnsOther: owned && owned.channelId !== channel.id ? owned.channelId : null,
      claimerIsStaff: isVoiceStaff(member, ctx.staffRoleIds),
    });
    if (refusal) return refusal;

    // A staff takeover with the owner still here: they stay in as a guest, so
    // a lock or hide doesn't shut them out of the channel they made.
    const claimed = await handOver(ctx, member.id, {
      add: ctx.ownerPresent ? [temp.ownerId] : [],
      reason: reasonFor(ctx, ctx.ownerPresent ? "Taken over by staff" : "Claimed"),
    });
    if (!claimed) return "You already own a channel. One channel each.";
    return ctx.ownerPresent ? `Taken over from <@${temp.ownerId}>. It's your channel now.` : "Claimed. It's your channel now.";
  },
});
