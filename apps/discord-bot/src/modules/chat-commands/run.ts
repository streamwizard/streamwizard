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
import { markCommandsDirty } from "@/modules/commands/schedule";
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

/** Runs a command for somebody in a server. Throws when Twitch or the database doesn't answer. */
export function runFor(server: CommandServer, command: Command, member: GuildMember, text: string, useId: string): Promise<CommandResult> {
  // Asked at most once, and only when the command needs it.
  let account: Promise<TwitchAccount | null> | undefined;
  const findAccount = async (): Promise<TwitchAccount | null> => {
    const viewer = await findLinkedViewer(supabase, server.userId, { discordUserId: member.id });
    return viewer && { id: viewer.twitch_user_id, name: viewer.twitch_display_name };
  };
  return run({
    command,
    all: server.commands,
    userId: server.userId,
    broadcasterId: server.broadcasterId,
    person: {
      platform: "discord",
      name: member.displayName,
      roleIds: [...member.roles.cache.keys()],
      isOwner: member.guild.ownerId === member.id,
      twitchAccount: () => (account ??= findAccount()),
    },
    personId: member.id,
    text,
    useId,
  });
}
