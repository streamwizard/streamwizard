import type { InteractionReplyOptions } from "discord.js";
import { reportError } from "@repo/sentry";
import { createReportThrottle, errorFingerprint } from "@repo/sentry/throttle";
import { viewerLinkRow } from "@/modules/viewer-link/link-page";
import type { DiscordCommandResult } from "./run";

export type Said = Pick<InteractionReplyOptions, "content" | "components">;

const CONNECT: Said = { content: "Connect your Twitch account to use this.", components: [viewerLinkRow()] };

/** What somebody gets instead of an answer. */
export function refusal(result: Exclude<DiscordCommandResult, { kind: "answer" | "starts" }>): Said {
  switch (result.kind) {
    case "not_linked":
      return CONNECT;
    case "not_allowed":
      return { content: "You can't use this command." };
    case "cooling_down":
      return { content: "That was just used. Try again in a moment." };
    case "not_now":
      return { content: result.when === "live" ? "This only works while the stream is live." : "This only works while the stream is offline." };
  }
}

// Twitch or the database being away goes wrong for every command at once.
const mayReport = createReportThrottle({ intervalMs: 10 * 60_000 });
export function reportCommandError(error: unknown, guildId: string): void {
  if (mayReport(errorFingerprint(error))) reportError(error, "discord-bot chat commands: run", { guildId });
}
