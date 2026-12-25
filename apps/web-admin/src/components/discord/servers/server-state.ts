import type { StreamerServer } from "@/types/discord";

/** What to call a server: only its id is left once its data is gone. */
export const serverName = (server: Pick<StreamerServer, "name" | "guildId">) => server.name ?? `Server ${server.guildId}`;

export const SERVER_STATES: Record<StreamerServer["state"], { label: string; variant: "default" | "outline" | "destructive" }> = {
  active: { label: "Active", variant: "default" },
  ended: { label: "Ended", variant: "outline" },
  removed: { label: "Removed", variant: "outline" },
  off: { label: "Turned off", variant: "destructive" },
};

const END_REASONS: Record<NonNullable<StreamerServer["endReason"]>, string> = {
  access_lost: "Whoever added the bot can't manage the server any more",
  owner_banned: "The owner is banned",
  no_invite: "The owner's invite is over",
};

/** The sentence next to the state. Null when the state says it all. */
export function stateReason({ state, endReason, block }: Pick<StreamerServer, "state" | "endReason" | "block">): string | null {
  if (block) return block.reason;
  if (state === "removed") return "The bot isn't in the server any more";
  return endReason && END_REASONS[endReason];
}

/** Turned off, but the bot didn't confirm that it left. */
export const stillHasBot = ({ block, botIsIn }: Pick<StreamerServer, "block" | "botIsIn">) => block !== null && botIsIn;
