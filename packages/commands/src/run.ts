import type { TwitchApi } from "@repo/twitch-api";
import type { UserStateService } from "@repo/user-state";
import type { ViewerStateService } from "@repo/user-state/viewer";
import type { Cooldown } from "@repo/workflows/audience/schema";
import { resolveTemplate, templatePaths } from "@repo/workflows/variables/resolve";
import { stateKeysUsed } from "@repo/workflows/variables/state-paths";
import { type BuiltinAction, builtinOf } from "./builtins";
import { createCooldowns } from "./cooldown";
import { type Platform, worksOn } from "./match";
import { answerOf, COMMAND_LIMITS, type Command, needsLink } from "./schema";
import { createTwitchFacts } from "./twitch";
import { type CommandPerson, mayUse, type TwitchAccount } from "./who";

/** One command somebody used. */
export type CommandUse = {
  command: Command;
  /** All commands of this streamer, for the list that !commands gives. */
  all: readonly Command[];
  /** The streamer's account, and their Twitch channel. */
  userId: string;
  broadcasterId: string;
  person: CommandPerson;
  /** The person's id on the platform they are on. */
  personId: string;
  text: string;
};

export type CommandResult =
  /**
   * `start` is there for a command that starts a workflow, and `text` is ""
   * then: the bot hands that in, with the person's Twitch
   * account when we know it and the cooldown that just started. `giveBack`
   * ends that one, for when the workflow couldn't be started. `does` is
   * something the bot does by itself, and `text` is "" then too.
   */
  | { kind: "answer"; text: string; does?: BuiltinAction; start?: { workflowId: string; user: TwitchAccount | null; cooldown: Cooldown & { commandId: string }; giveBack(): void } }
  /** The other ones changed nothing: no cooldown started. */
  | { kind: "not_allowed" }
  /** Somebody in Discord has to connect their Twitch account first. */
  | { kind: "not_linked" }
  /** It only works while the channel is live, or only while it isn't. */
  | { kind: "not_now"; when: "live" | "offline" }
  | { kind: "cooling_down" };

export type CommandServices = {
  twitch(broadcasterId: string): TwitchApi;
  channelValues: Pick<UserStateService, "get">;
  viewerValues: Pick<ViewerStateService, "get">;
  now?: () => number;
};

/** What the database says about a saved value that is gone (packages/workflows' state steps know the same code). */
const GONE = "P0002";

/** Null for a saved value the streamer deleted: the answer goes on without it. */
async function orNothing<T>(work: Promise<T>): Promise<T | null> {
  try {
    return await work;
  } catch (error) {
    if ((error as { code?: string } | null)?.code === GONE) return null;
    throw error;
  }
}

/** Runs commands the same way on both platforms. Throws when Twitch or the database doesn't answer: say "try again later" then, never "no". */
export function createCommandRunner(services: CommandServices) {
  const now = services.now ?? Date.now;
  const factsFor = createTwitchFacts(services.twitch, services.now);
  const cooldowns = createCooldowns(services.now);

  async function savedValues(userId: string, account: TwitchAccount | null, paths: readonly string[]) {
    const used = stateKeysUsed(paths);
    const read = async (keys: string[], get: (key: string) => Promise<unknown>) =>
      Object.fromEntries(await Promise.all(keys.map(async (key) => [key, await orNothing(get(key))] as const)));
    return {
      state: await read(used.channel, (key) => services.channelValues.get(userId, key)),
      viewer: account ? await read(used.viewer, async (key) => (await services.viewerValues.get(userId, key, account.id)).value) : {},
    };
  }

  return async function run({ command, all, person, personId, broadcasterId, userId, text }: CommandUse): Promise<CommandResult> {
    const twitch = factsFor(broadcasterId);

    // The order matters: no cooldown starts before we know that this person gets an answer.
    const may = await mayUse(command, person, broadcasterId, twitch, now());
    if (may === "no") return { kind: "not_allowed" };
    if (may === "not_linked") return { kind: "not_linked" };
    const needsAccount = needsLink(command);
    // A workflow gets the account when there is one, and runs without it too.
    const account = needsAccount || command.workflowId ? await twitchAccountOf(person) : null;
    if (needsAccount && !account) return { kind: "not_linked" };
    if (command.activeWhen !== "always" && (await twitch.isLive()) !== (command.activeWhen === "live")) {
      return { kind: "not_now", when: command.activeWhen };
    }
    const giveBack = cooldowns.take(command, personId);
    if (!giveBack) return { kind: "cooling_down" };
    if (command.workflowId) {
      return { kind: "answer", text: "", start: { workflowId: command.workflowId, user: account, cooldown: { ...command.cooldown, commandId: command.id }, giveBack } };
    }

    const does = builtinOf(command.builtin)?.does;
    if (does) return { kind: "answer", text: "", does };

    const template = answerOf(command);
    const paths = templatePaths(template);
    const event = { name: person.name, text, commands: paths.includes("event.commands") ? listFor(all, person.platform) : null };
    const saved = await savedValues(userId, account, paths).catch((error: unknown) => {
      giveBack();
      throw error;
    });
    const answer = resolveTemplate(template, { event, ...saved }, { maxLength: COMMAND_LIMITS.answer });
    // A value somebody typed can come first, and Twitch reads "/ban ..." as a command.
    return { kind: "answer", text: answer.replace(/^[/.\s]+/, "") };
  };
}

async function twitchAccountOf(person: CommandPerson): Promise<TwitchAccount | null> {
  if (person.platform === "discord") return person.twitchAccount();
  return person.message.data.user;
}

/** The commands everybody can use, the way people type them there. */
function listFor(all: readonly Command[], platform: Platform): string {
  return all
    .filter((command) => worksOn(command, platform))
    .filter(({ twitchWho, discordWho }) => (platform === "twitch" ? twitchWho.roles.includes("everyone") : discordWho.everyone))
    .map(({ names }) => `${platform === "twitch" ? "!" : "/"}${names[0]}`)
    .join(" ");
}

export type CommandRunner = ReturnType<typeof createCommandRunner>;
