import type { TwitchApi } from "@repo/twitch-api";
import type { UserStateService } from "@repo/user-state";
import type { ViewerStateService } from "@repo/user-state/viewer";
import type { Cooldown } from "@repo/workflows/audience/schema";
import { resolveTemplate, templatePaths } from "@repo/workflows/variables/resolve";
import { stateKeysUsed } from "@repo/workflows/variables/state-paths";
import { type ActionResult, RUN_ACTION } from "./actions";
import { builtinOf } from "./builtins";
import { createCooldowns } from "./cooldown";
import type { EditCommands } from "./edit";
import { type Platform, worksOn } from "./match";
import { answerOf, COMMAND_LIMITS, type Command, needsLinkFor } from "./schema";
import { timeSince } from "./time";
import { createTwitchFacts, type TwitchFacts } from "./twitch";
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
  /** The same for the same message, so it counts once when it comes in twice. */
  useId: string;
};

export type CommandResult =
  /**
   * `text` is "" when it says nothing. `start` is there for a command that
   * starts a workflow: the bot hands that in, with the person's Twitch
   * account when we know it and the cooldown that just started.
   */
  | { kind: "answer"; text: string; start?: { workflowId: string; user: TwitchAccount | null; cooldown: Cooldown & { commandId: string } } }
  /** The other ones changed nothing: no cooldown started and nothing was counted. */
  | { kind: "not_allowed" }
  /** Somebody in Discord has to connect their Twitch account first. */
  | { kind: "not_linked" }
  /** It only works while the channel is live, or only while it isn't. */
  | { kind: "not_now"; when: "live" | "offline" }
  | { kind: "cooling_down" };

export type CommandServices = {
  twitch(broadcasterId: string): TwitchApi;
  channelValues: Pick<UserStateService, "get" | "increment">;
  viewerValues: Pick<ViewerStateService, "get" | "increment">;
  editCommands: EditCommands;
  now?: () => number;
};

/** The database says no to a value that is gone, full or not a number (packages/workflows' state steps know the same codes). */
const REFUSALS = new Set(["P0002", "22023", "23514"]);

/** Null for a saved value the streamer deleted or changed: the answer goes on without it. */
async function orNothing<T>(work: Promise<T>): Promise<T | null> {
  try {
    return await work;
  } catch (error) {
    if (REFUSALS.has((error as { code?: string } | null)?.code ?? "")) return null;
    throw error;
  }
}

/** Runs commands the same way on both platforms. Throws when Twitch or the database doesn't answer: say "try again later" then, never "no". */
export function createCommandRunner(services: CommandServices) {
  const now = services.now ?? Date.now;
  const factsFor = createTwitchFacts(services.twitch, services.now);
  const cooldowns = createCooldowns(services.now);

  async function eventValues(use: CommandUse, account: TwitchAccount | null, twitch: TwitchFacts, paths: ReadonlySet<string>): Promise<Record<string, string | null>> {
    const has = (name: string) => paths.has(`event.${name}`);
    const since = (date: Date | null) => date && timeSince(date, now());
    const [channel, live, followed, made] = await Promise.all([
      has("channel") || has("title") || has("game") ? twitch.channel() : null,
      has("uptime") ? twitch.liveSince() : null,
      has("follow_time") && account ? twitch.followedAt(account.id) : null,
      has("account_age") && account ? twitch.accountMadeAt(account.id) : null,
    ]);
    return {
      name: use.person.name,
      text: use.text,
      channel: channel?.name ?? null,
      title: channel?.title ?? null,
      game: channel?.game ?? null,
      uptime: since(live),
      twitch_name: account?.name ?? null,
      follow_time: since(followed),
      account_age: since(made),
      commands: has("commands") ? listFor(use.all, use.person.platform) : null,
    };
  }

  async function count({ command, userId, useId }: CommandUse, account: TwitchAccount | null): Promise<void> {
    if (!command.counts) return;
    const { scope, key, by } = command.counts;
    const once = { opId: `command:${useId}` };
    if (scope === "channel") await orNothing(services.channelValues.increment(userId, key, by, once));
    else if (account) await orNothing(services.viewerValues.increment(userId, key, account, by, once));
  }

  async function savedValues(userId: string, account: TwitchAccount | null, paths: readonly string[]) {
    const used = stateKeysUsed(paths);
    const read = async (keys: string[], get: (key: string) => Promise<unknown>) =>
      Object.fromEntries(await Promise.all(keys.map(async (key) => [key, await orNothing(get(key))] as const)));
    return {
      state: await read(used.channel, (key) => services.channelValues.get(userId, key)),
      viewer: account ? await read(used.viewer, async (key) => (await services.viewerValues.get(userId, key, account.id)).value) : {},
    };
  }

  return async function run(use: CommandUse): Promise<CommandResult> {
    const { command, person, broadcasterId, userId } = use;
    const twitch = factsFor(broadcasterId);
    const builtin = builtinOf(command.builtin);

    // The order matters: nothing starts or counts before we know that this person gets an answer.
    const may = await mayUse(command, person, broadcasterId, twitch, now());
    if (may === "no") return { kind: "not_allowed" };
    if (may === "not_linked") return { kind: "not_linked" };
    const needsAccount = needsLinkFor(command).length > 0;
    // A workflow gets the account when there is one, and runs without it too.
    const account = needsAccount || command.workflowId ? await twitchAccountOf(person) : null;
    if (needsAccount && !account) return { kind: "not_linked" };
    if (command.activeWhen !== "always" && ((await twitch.liveSince()) !== null) !== (command.activeWhen === "live")) {
      return { kind: "not_now", when: command.activeWhen };
    }

    const template = answerOf(command);
    const paths = templatePaths(`${template} ${builtin?.whenEmpty?.answer ?? ""}`);
    // Asks Twitch nothing for a command that stays quiet, and starts the cooldown only once Twitch answered.
    if (cooldowns.isQuiet(command, use.personId)) return { kind: "cooling_down" };
    const values = await eventValues(use, account, twitch, new Set(paths));
    if (!cooldowns.take(command, use.personId)) return { kind: "cooling_down" };

    const done: ActionResult = builtin?.action
      ? await RUN_ACTION[builtin.action]({ userId, broadcasterId, text: use.text, twitch, api: services.twitch(broadcasterId), editCommands: services.editCommands })
      : { values: {} };
    if ("say" in done) return { kind: "answer", text: done.say };

    await count(use, account);
    const event: Record<string, string | null> = { ...values, ...done.values };
    const { whenEmpty } = builtin ?? {};
    const isEmpty = command.answer === null && whenEmpty && !event[whenEmpty.path.replace("event.", "")];
    const saved = await savedValues(userId, account, paths);
    const text = resolveTemplate(isEmpty ? whenEmpty.answer : template, { event, ...saved }, { maxLength: COMMAND_LIMITS.answer });
    // A value somebody typed can come first, and Twitch reads "/ban ..." as a command.
    const answer = { kind: "answer" as const, text: text.replace(/^[/.\s]+/, "") };
    return command.workflowId ? { ...answer, start: { workflowId: command.workflowId, user: account, cooldown: { ...command.cooldown, commandId: command.id } } } : answer;
  };
}

async function twitchAccountOf(person: CommandPerson): Promise<TwitchAccount | null> {
  if (person.platform === "discord") return person.twitchAccount();
  return person.message.data.user;
}

/** The commands everybody can use, by the name people type. */
function listFor(all: readonly Command[], platform: Platform): string {
  return all
    .filter((command) => worksOn(command, platform))
    .filter(({ twitchWho, discordWho }) => (platform === "twitch" ? twitchWho.roles.includes("everyone") : discordWho.everyone))
    .map(({ names }) => `!${names[0]}`)
    .join(" ");
}

export type CommandRunner = ReturnType<typeof createCommandRunner>;
