import type { Guild } from "discord.js";
import { reportError } from "@repo/sentry";
import { serialized } from "@/lib/serialized";
import { FEATURES } from "@/modules/features";
import { dropServerAccess, readServerAccess } from "./access";
import { worksIn, type BotFeature } from "./feature";

/** The features that had their first pass, by active server. A server that ends or goes is taken out, and starts anew after. */
const started = new Map<string, Set<BotFeature>>();

/** Something about the server was saved: everything the bot remembers about it is read again. */
export function dropServerCaches(guildId: string): void {
  dropServerAccess(guildId);
  for (const feature of FEATURES) feature.forget?.(guildId);
}

/** The bot isn't in the server anymore. */
export function forgetServer(guildId: string): void {
  started.delete(guildId);
  dropServerCaches(guildId);
}

/** False when it failed, which is reported here: one feature never holds up the others. */
async function runHook(feature: BotFeature, hook: "update" | "start", guild: Guild): Promise<boolean> {
  try {
    await feature[hook]?.(guild);
    return true;
  } catch (error) {
    reportError(error, `discord-bot servers: ${hook} ${feature.name}`, { guildId: guild.id });
    return false;
  }
}

/**
 * Brings a streamer's server up to date with what is saved: every feature's
 * update(), and start() for the ones that just became active there. Those are
 * the features whose switch is in `switchedOn`, and every one that is on and
 * didn't have a first pass yet: the server itself starts (again), or the
 * dashboard couldn't reach the bot when the switch went on. A start that fails
 * gets another chance with the next call, within the hour. Never throws, and
 * never runs twice at once for the same server.
 */
export function syncServer(guild: Guild, switchedOn: readonly string[] = []): Promise<void> {
  return serialized(`sync-server:${guild.id}`, async () => {
    const access = await readServerAccess(guild.id);
    // Also when the database couldn't be asked: what just went on would be forgotten otherwise.
    if (access?.kind !== "active") started.delete(guild.id);
    if (access?.kind !== "active" && access?.kind !== "ended") return;

    for (const feature of FEATURES) if (feature.inStreamerServers !== "never") await runHook(feature, "update", guild);
    if (access.kind === "ended") return;

    const done = started.get(guild.id) ?? new Set();
    started.set(guild.id, done);
    for (const feature of FEATURES) {
      const works = worksIn(feature, access);
      if (works && done.has(feature) && !switchedOn.includes(feature.inStreamerServers)) continue;
      done.delete(feature);
      if (works && (await runHook(feature, "start", guild))) done.add(feature);
    }
  });
}
