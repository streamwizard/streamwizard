import { z } from "zod";

// Villager chat: vanilla villagers speak lines from the Twitch chat of the streamers standing in their village
// (ws-server modules/minecraft/villagers, mod villager/VillagerChat). The mod says who is in which village
// (village.presence); ws-server picks a line, voices it and sends villager.say plus the audio; the mod answers
// villager.done when the line is over.

/** A village: its start chunk, "x,z" (the mod's village/Villages id, the same one AI Coen uses). */
export const villageIdSchema = z.string().regex(/^-?\d{1,7},-?\d{1,7}$/);

/** Villages with players in them at once, on one server. */
export const VILLAGER_MAX_VILLAGES = 64;
/** Players listed in one village. */
export const VILLAGER_MAX_PLAYERS = 32;
/** A chat line as spoken (after cleaning). */
export const VILLAGER_MAX_TEXT = 140;

/** The audio stream of one spoken line (audio.chunk / audio.end). */
export function villagerStreamId(village: string, n: number): string {
  return `villager:${village}:${n}`;
}
