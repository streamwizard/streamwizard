import type { AnySelectMenuInteraction, ButtonInteraction, Guild, ModalSubmitInteraction } from "discord.js";
import type { DiscordServerFeature } from "@repo/supabase/queries/discord/servers/settings";
import type { ServerRoute } from "@/http/server-route";
import { mayFinish, mayStart, type ServerAccess } from "./access";

/** Buttons, menus and forms that belong together, by their custom id. A route without the right kind of handler doesn't answer. */
export interface ComponentRoute {
  matches(customId: string): boolean;
  /** The ones that finish something that is running. They keep working after the switch went off or the plan ended. */
  finishes?(customId: string): boolean;
  button?(interaction: ButtonInteraction): Promise<void>;
  menu?(interaction: AnySelectMenuInteraction): Promise<void>;
  form?(interaction: ModalSubmitInteraction): Promise<void>;
}

/**
 * Something the bot does, with everything it needs from the rest of the bot.
 * A feature describes itself in its own folder and gets one line in
 * modules/features.ts. Events aren't in here: a listener in src/events asks
 * access.ts itself.
 */
export interface BotFeature {
  /** For error reports. */
  name: string;
  /** Whether StreamWizard's own server has it. */
  inOwnServer: boolean;
  /** For a streamer's server: the switch that has to be on, "always" for something every server has, or "never". */
  inStreamerServers: DiscordServerFeature | "always" | "never";
  /** With "always": also after the plan ended, for as long as the bot is still there. */
  alsoWhenEnded?: true;

  /** Names of commands in src/commands, slash commands and right-click entries alike. A command nobody names works in our own server only. */
  commands?: readonly string[];
  /** Commands that also finish something that is running. See ComponentRoute.finishes. */
  finishingCommands?: readonly string[];
  components?: readonly ComponentRoute[];
  /** What the dashboard can ask for one server. */
  serverRoutes?: readonly ServerRoute[];

  /** Something about a server was saved: drop what is remembered about it. */
  forget?(guildId: string): void;
  /**
   * Bring Discord up to date with what is saved. For every streamer's server
   * the bot is in, ended ones too: after a save, when the bot starts, and every
   * hour. So it does nothing when nothing changed.
   */
  update?(guild: Guild): Promise<void>;
  /**
   * The first pass for a streamer's server where this is on: its switch just
   * went on, the bot came (back) to the server, its plan or access is back, or
   * the bot started. It can run again for a server that is already done.
   */
  start?(guild: Guild): Promise<void>;
  /** This Discord account was just linked to a Twitch account. Asked once, not per server. */
  viewerLinked?(discordUserId: string): Promise<void>;
}

/** Whether a feature works in a server. `finishes`: for what only finishes something that is running. */
export function worksIn(feature: BotFeature, access: ServerAccess, finishes = false): boolean {
  const { inOwnServer, inStreamerServers } = feature;
  if (access.kind === "own") return inOwnServer;
  if (inStreamerServers === "never") return false;
  if (finishes) return mayFinish(access);
  if (inStreamerServers !== "always") return mayStart(access, inStreamerServers);
  return access.kind === "active" || (access.kind === "ended" && feature.alsoWhenEnded === true);
}
