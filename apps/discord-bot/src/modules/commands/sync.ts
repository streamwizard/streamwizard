import { DiscordAPIError, RESTJSONErrorCodes, type Client, type REST } from "discord.js";
import { reportError } from "@repo/sentry";
import { forgetCommandIds } from "@/lib/voice/channel";
import { getServerAccess, type ServerAccess } from "@/modules/servers/access";
import { limitWaitMs } from "@/modules/voice/refusal";
import { impatientRest } from "@/modules/voice/rest";
import { MAY_NOT_ADD, refusedCommand, setCommandProblems, TOO_MANY_TODAY, type CommandProblem } from "./problems";
import { startLooking } from "./schedule";
import { setServerCommands, type CommandsResult } from "./set-commands";
import { wantedCommands } from "./wanted";

// Every server has its own list of slash commands and right-click entries: ours
// has all of them, a streamer's server those of what is switched on there, and
// any other server none.

/** After an error, and as long as it goes on. */
const AGAIN_MS = 10 * 60_000;
/** Longer than any limit but the one on new commands per day. */
const PATIENCE_MS = 60_000;

let rest: REST | null = null;
const restOf = (client: Client): REST => (rest ??= impatientRest(client, (limit) => limitWaitMs(limit) > PATIENCE_MS));

/** What the streamer has to know. What is wrong with one of our own commands is for us. */
function problemsIn(client: Client, guildId: string, access: ServerAccess, { refused, newlyRefused, goOnAt }: CommandsResult): CommandProblem[] {
  const isOurs = (name: string) => client.commands.has(name);
  for (const name of newlyRefused.filter(isOurs)) {
    reportError(new Error(`Discord doesn't take our command "${name}"`), "discord-bot commands: refused", { guildId });
  }
  if (goOnAt !== null && access.kind === "own") {
    reportError(new Error("Discord takes no more new commands today"), "discord-bot commands: too many", { guildId });
  }
  const problems = refused.filter((name) => !isOurs(name)).map(refusedCommand);
  return goOnAt === null ? problems : [...problems, TOO_MANY_TODAY];
}

async function updateServer(client: Client<true>, guildId: string): Promise<number | null> {
  // An error here keeps the commands as they are: no answer isn't "no commands".
  const access = await getServerAccess(guildId);
  const isStreamers = access.kind === "active" || access.kind === "ended";
  let result: CommandsResult;
  try {
    result = await setServerCommands(restOf(client), client.application.id, guildId, await wantedCommands(client, guildId, access));
  } catch (error) {
    // The bot was added without its commands, so there are none to take away either.
    if (!(error instanceof DiscordAPIError) || error.code !== RESTJSONErrorCodes.MissingAccess || access.kind === "own") throw error;
    if (isStreamers) await setCommandProblems(guildId, access.kind === "active" ? [MAY_NOT_ADD] : []);
    return null;
  }

  if (result.changed) forgetCommandIds(guildId);
  const problems = problemsIn(client, guildId, access, result);
  if (isStreamers) await setCommandProblems(guildId, problems);
  return result.goOnAt === null ? null : Math.max(result.goOnAt - Date.now(), AGAIN_MS);
}

/** Brings the commands of every server the bot is in up to date, and from then on of each one that markCommandsDirty() names. */
export function startCommandSync(client: Client<true>): void {
  startLooking(async (guildId) => {
    // The bot left it in the meantime.
    if (!client.guilds.cache.has(guildId)) return null;
    try {
      return await updateServer(client, guildId);
    } catch (error) {
      reportError(error, "discord-bot commands: set", { guildId });
      return AGAIN_MS;
    }
  }, [...client.guilds.cache.keys()]);
}
