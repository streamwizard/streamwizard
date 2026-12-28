import type { GuildMember } from "discord.js";
import { createEditCommands } from "@repo/commands/edit";
import { type CommandResult, createCommandRunner } from "@repo/commands/run";
import type { Command } from "@repo/commands/schema";
import type { TwitchAccount } from "@repo/commands/who";
import { reportError } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import { listActiveServers } from "@repo/supabase/queries/discord/servers/servers";
import { findLinkedViewer } from "@repo/supabase/queries/discord/servers/viewers";
import { TwitchApi } from "@repo/twitch-api";
import { createUserStateService } from "@repo/user-state";
import { createViewerStateService } from "@repo/user-state/viewer";
import { commandUsed } from "@repo/workflows/events/command";
import type { DiscordRef } from "@repo/workflows/events/types";
import { markCommandsDirty } from "@/modules/commands/schedule";
import { handIn } from "@/modules/workflows/hand-in";
import { type CommandServer, forgetCommands } from "./lookup";

/** `!cmd` changed the list, so every server of this streamer has to show it. */
async function showInServers(userId: string): Promise<void> {
  try {
    for (const { server } of await listActiveServers(supabase, { userId })) markCommandsDirty(server.guild_id);
  } catch (error) {
    // The hourly pass brings them up to date as well.
    reportError(error, "discord-bot chat commands: show", { userId });
  }
}

const run = createCommandRunner({
  twitch: (broadcasterId) => new TwitchApi(broadcasterId),
  // Not pushed to open overlays: this bot has no way in to ws-server. They read the number again by themselves.
  channelValues: createUserStateService({ client: supabase }),
  viewerValues: createViewerStateService({ client: supabase }),
  editCommands: createEditCommands(supabase, (userId) => {
    forgetCommands();
    void showInServers(userId);
  }),
});

/** What somebody typed, or gave with a slash command. */
interface Use {
  /** The name they used, without the "!" or "/". */
  name: string;
  text: string;
  channel: DiscordRef;
  at: Date;
  /** The message or the interaction. */
  id: string;
}

/** "not_started": it starts a workflow, and the engine's queue didn't take it. */
export type DiscordCommandResult = CommandResult | { kind: "not_started" };

/** Runs a command for somebody in a server, and starts its workflow. Throws when Twitch or the database doesn't answer. */
export async function runFor(server: CommandServer, command: Command, member: GuildMember, use: Use): Promise<DiscordCommandResult> {
  // Asked at most once, and only when the command needs it.
  let account: Promise<TwitchAccount | null> | undefined;
  const findAccount = async (): Promise<TwitchAccount | null> => {
    const viewer = await findLinkedViewer(supabase, server.userId, { discordUserId: member.id });
    return viewer && { id: viewer.twitch_user_id, login: viewer.twitch_login, name: viewer.twitch_display_name };
  };
  const { userId, broadcasterId } = server;
  const result = await run({
    command,
    all: server.commands,
    userId,
    broadcasterId,
    person: {
      platform: "discord",
      name: member.displayName,
      roleIds: [...member.roles.cache.keys()],
      isOwner: member.guild.ownerId === member.id,
      twitchAccount: () => (account ??= findAccount()),
    },
    personId: member.id,
    text: use.text,
    useId: use.id,
  });
  if (result.kind !== "answer" || !result.start) return result;
  const event = commandUsed({
    ...result.start,
    platform: "discord",
    broadcasterId,
    useId: use.id,
    at: use.at,
    command: use.name,
    text: use.text,
    member: { id: member.id, name: member.displayName },
    channel: use.channel,
    server: { id: member.guild.id, name: member.guild.name },
  });
  return (await handIn(server, event)) ? result : { kind: "not_started" };
}
