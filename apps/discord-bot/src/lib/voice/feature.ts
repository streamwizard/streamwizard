import type { BotFeature } from "@/modules/servers/feature";
import { seatWaitingMembers } from "@/modules/voice/lobby";
import { forgetVoice, updateVoice } from "@/modules/voice/server-update";
import { handleVoiceInteraction, isVoiceInteraction } from "./buttons";

export const voiceFeature: BotFeature = {
  name: "voice",
  inOwnServer: true,
  inStreamerServers: "voice",
  commands: ["voice-rename-block", "voice-rename-unblock"],
  // These work on a channel that is already there, which stays its owner's until it's empty.
  finishingCommands: [
    "voice-ban",
    "voice-claim",
    "voice-clean",
    "voice-hide",
    "voice-invite",
    "voice-kick",
    "voice-limit",
    "voice-lock",
    "voice-owner",
    "voice-rename",
    "voice-reset",
    "voice-reveal",
    "voice-transfer",
    "voice-unban",
    "voice-unlock",
  ],
  components: [{ matches: isVoiceInteraction, finishes: () => true, button: handleVoiceInteraction, form: handleVoiceInteraction }],
  forget: forgetVoice,
  update: updateVoice,
  start: seatWaitingMembers,
};
