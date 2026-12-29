import type { Cooldown } from "../audience/schema";
import { cutText } from "../lib/text";
import { memberRef, named } from "./discord-refs";
import type { DiscordMember, DiscordRef } from "./discord-types";
import { COMMAND_TEXT_MAX, type UserRef } from "./envelope";
import type { NeutralEventOf } from "./types";

type Used = {
  /** The one workflow this command starts. */
  workflowId: string;
  /** The streamer's own Twitch channel. */
  broadcasterId: string;
  /** The chat message or the interaction it was used with: the same one twice starts one run. */
  useId: string;
  at: Date;
  /** Without the "!" or "/". */
  command: string;
  text: string;
  /** What the bot keeps itself to, and which command it belongs to. */
  cooldown: Cooldown & { commandId: string };
} & (
  | { platform: "twitch"; user: UserRef }
  | {
      platform: "discord";
      /** The Twitch account they connected. */
      user: UserRef | null;
      member: DiscordMember;
      channel: DiscordRef;
      server: DiscordRef;
    }
);

/** "add !rules Be nice" is "add", "!rules" and "Be nice". */
function wordsOf(text: string) {
  const [, firstWord = "", secondWord = "", afterSecondWord = ""] = /^(\S*)\s*(\S*)\s*([\s\S]*)$/.exec(text) ?? [];
  return { firstWord, secondWord, afterSecondWord };
}

/** What a bot hands in when somebody used a command that starts a workflow, once it knows that they may. */
export function commandUsed(use: Used): NeutralEventOf<"command.used"> {
  const inDiscord = use.platform === "discord";
  const text = cutText(use.text.trim(), COMMAND_TEXT_MAX);
  return {
    type: "command.used",
    provider: use.platform,
    // The chat message is an event of its own, with that id.
    id: `command-${use.useId}`,
    broadcasterId: use.broadcasterId,
    occurredAt: use.at.toISOString(),
    data: {
      workflowId: use.workflowId,
      platform: use.platform,
      command: use.command,
      text,
      ...wordsOf(text),
      name: inDiscord ? memberRef(use.member).name : use.user.name,
      user: use.user,
      messageId: inDiscord ? null : use.useId,
      member: inDiscord ? memberRef(use.member) : null,
      channel: inDiscord ? named(use.channel) : null,
      server: inDiscord ? named(use.server) : null,
      cooldown: use.cooldown,
    },
  };
}
