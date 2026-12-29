import { InteractionContextType, SlashCommandBuilder } from "discord.js";
import { CLIP_OPTION, postClip, suggestClips } from "@/modules/clips/find-clip";
import type { Command } from "../types/discord";

export default {
  data: new SlashCommandBuilder()
    .setName("clip")
    .setDescription("Share a clip of this channel")
    .setContexts(InteractionContextType.Guild)
    .addStringOption((option) =>
      option.setName(CLIP_OPTION).setDescription("A word from the title. Leave it out for a random one").setMaxLength(100).setAutocomplete(true),
    ),
  execute: postClip,
  autocomplete: suggestClips,
} satisfies Command;
