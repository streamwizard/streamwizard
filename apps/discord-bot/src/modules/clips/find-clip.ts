import type { AutocompleteInteraction, ChatInputCommandInteraction } from "discord.js";
import { buildClipPost } from "@repo/discord-message/clips";
import { cutText } from "@repo/discord-message/text";
import { isTwitchClipId } from "@repo/schemas/ids";
import { supabase } from "@repo/supabase";
import { type ClipToPost, getClipOf, pickBestClip, searchClips } from "@repo/supabase/queries/discord/servers/clips";
import { TtlCache } from "@repo/ttl-cache";
import { answer, NOT_HERE, tell } from "@/modules/interactions/answers";
import { getServerAccess } from "@/modules/servers/access";

// /clip in a streamer's server: only clips of whoever connected the server.
// Discord waits three seconds for an answer, so every question to the database
// is one short list.

export const CLIP_OPTION = "clip";
/** Discord's own limit for a suggestion. */
const SUGGESTION_MAX = 100;

const WAIT_MS = 30_000;
/** When somebody may post the next clip in a server. */
const nextClip = new TtlCache<{ at: number }>({ ttlMs: WAIT_MS, maxEntries: 20_000 });

/** The account whose clips a server shows. */
async function ownerOf(guildId: string | null): Promise<string | null> {
  const access = guildId === null ? null : await getServerAccess(guildId);
  return access?.kind === "active" ? access.server.server.user_id : null;
}

/** Discord shows a suggestion as plain text, so nothing is escaped. One that is too long makes Discord refuse the whole list. */
const suggestion = ({ title, twitch_clip_id }: ClipToPost) => ({
  name: cutText((title ?? "").replace(/[\s\p{Cc}]+/gu, " ").trim(), SUGGESTION_MAX) || "A clip without a title",
  value: twitch_clip_id,
});

export async function suggestClips(interaction: AutocompleteInteraction): Promise<void> {
  const owner = await ownerOf(interaction.guildId);
  const clips = owner ? await searchClips(supabase, owner, interaction.options.getFocused().trim()) : [];
  await interaction.respond(clips.map(suggestion));
}

/** The picked clip. Somebody can also press Enter without picking: then the best one with that text. */
async function findClip(owner: string, asked: string): Promise<ClipToPost | null> {
  if (!asked) return pickBestClip(supabase, owner);
  const picked = isTwitchClipId(asked) ? await getClipOf(supabase, owner, asked) : null;
  return picked ?? (await searchClips(supabase, owner, asked))[0] ?? null;
}

export async function postClip(interaction: ChatInputCommandInteraction): Promise<void> {
  const owner = await ownerOf(interaction.guildId);
  if (!owner) return tell(interaction, NOT_HERE);

  const person = `${interaction.guildId}:${interaction.user.id}`;
  const waiting = nextClip.get(person);
  if (waiting) return tell(interaction, `One clip at a time. Try again in ${Math.max(1, Math.ceil((waiting.at - Date.now()) / 1000))} seconds.`);
  // Before the first question, so two at once don't both get through.
  nextClip.set(person, { at: Date.now() + WAIT_MS });

  let posted = false;
  try {
    const asked = interaction.options.getString(CLIP_OPTION)?.trim() ?? "";
    const clip = await findClip(owner, asked);
    if (!clip) return await tell(interaction, asked ? "No clip with that in the title. Try another word." : "There are no clips of this channel yet.");
    const { content } = buildClipPost({ clipId: clip.twitch_clip_id, title: clip.title ?? "", creator: clip.creator_name, streamer: clip.broadcaster_name ?? "", text: "" });
    posted = (await answer(() => interaction.reply({ content, allowedMentions: { parse: [] } }))) !== "too_late";
  } finally {
    if (!posted) nextClip.delete(person);
  }
}

/** For tests. */
export const resetClipWaits = (): void => nextClip.clear();
