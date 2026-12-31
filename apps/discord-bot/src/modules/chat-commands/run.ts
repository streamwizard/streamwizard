import type { GuildMember } from "discord.js";
import { type CommandResult, createCommandRunner } from "@repo/commands/run";
import type { Command } from "@repo/commands/schema";
import type { TwitchAccount } from "@repo/commands/who";
import { supabase } from "@repo/supabase";
import { findLinkedViewer } from "@repo/supabase/queries/discord/servers/viewers";
import { TwitchApi } from "@repo/twitch-api";
import { createUserStateService } from "@repo/user-state";
import { createViewerStateService } from "@repo/user-state/viewer";
import { commandUsed } from "@repo/workflows/events/command";
import type { DiscordRef } from "@repo/workflows/events/discord-types";
import type { NeutralEventOf } from "@repo/workflows/events/types";
import { knownMember } from "@/modules/workflows/member-facts";
import type { CommandServer } from "./lookup";

const run = createCommandRunner({
  twitch: (broadcasterId) => new TwitchApi(broadcasterId),
  channelValues: createUserStateService({ client: supabase }),
  viewerValues: createViewerStateService({ client: supabase }),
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

/** "starts": hand in the event to start its workflow. `answers`: that one has an answer of its own. `giveBack`: ends the cooldown, for when it couldn't be handed in. */
export type DiscordCommandResult = CommandResult | { kind: "starts"; event: NeutralEventOf<"command.used">; answers: boolean; giveBack(): void };

/** Runs a command for somebody in a server. Throws when Twitch or the database doesn't answer. */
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
  });
  if (result.kind !== "answer" || !result.start) return result;
  const { giveBack, ...start } = result.start;
  const event = commandUsed({
    ...start,
    platform: "discord",
    broadcasterId,
    useId: use.id,
    at: use.at,
    command: use.name,
    text: use.text,
    member: knownMember(member),
    channel: use.channel,
    server: { id: member.guild.id, name: member.guild.name },
  });
  return { kind: "starts", event, answers: command.workflow?.answers ?? false, giveBack };
}
