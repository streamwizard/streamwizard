import { env } from "@/lib/env";
import { minecraftRotation, minecraftVillagers } from "./channel-points";

const ROTATION_TICK_MS = 15_000;

/** Switches reward packs whose time is up (rotation.ts). Off without Minecraft servers. */
export function startRotationTicks(): ReturnType<typeof setInterval> | null {
  if (!env.MINECRAFT_SERVER_KEYS) return null;
  // `bun --hot` re-runs this on every reload without clearing old timers; a
  // second ticker would switch packs twice. Keep exactly one.
  const holder = globalThis as { __minecraftRotationTimer?: ReturnType<typeof setInterval> };
  if (holder.__minecraftRotationTimer) clearInterval(holder.__minecraftRotationTimer);
  let busy = false;
  holder.__minecraftRotationTimer = setInterval(() => {
    // A slow Twitch round must not stack ticks.
    if (busy) return;
    busy = true;
    void minecraftRotation.tick().finally(() => {
      busy = false;
    });
  }, ROTATION_TICK_MS);
  return holder.__minecraftRotationTimer;
}

const VILLAGER_TICK_MS = 1_000;

/** Lets every village with streamers in it say its next chat line (villagers/director.ts). Off without Minecraft servers. */
export function startVillagerTicks(): ReturnType<typeof setInterval> | null {
  if (!env.MINECRAFT_SERVER_KEYS || !env.VILLAGER_CHAT_ENABLED) return null;
  // One ticker across `bun --hot` reloads, as above.
  const holder = globalThis as { __minecraftVillagerTimer?: ReturnType<typeof setInterval> };
  if (holder.__minecraftVillagerTimer) clearInterval(holder.__minecraftVillagerTimer);
  holder.__minecraftVillagerTimer = setInterval(() => minecraftVillagers.tick(), VILLAGER_TICK_MS);
  return holder.__minecraftVillagerTimer;
}
