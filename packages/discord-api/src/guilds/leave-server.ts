import { DiscordApiError, DiscordRateLimitError } from "../errors";
import { DiscordGuildsClient } from "./guilds";
import { DiscordMembersClient } from "./members";

/** How long a leaver spends on taking roles off, over all its servers and tries. */
const ROLES_BUDGET_MS = 20_000;
const REASON = "StreamWizard's bot is leaving this server";

export interface ServerToLeave {
  guildId: string;
  /** Roles the bot gave and hasn't taken back. */
  givenRoles: readonly { discordUserId: string; roleId: string }[];
}

export interface ServerLeaverOptions {
  /** StreamWizard's own server, which the bot never leaves this way. Undefined when it isn't set. */
  ownGuildId: string | undefined;
  /** DISCORD_BOT_TOKEN when left out. */
  botToken?: string;
  /**
   * Called before a role is taken off, to save that it was us: markRoleChanges()
   * of @repo/supabase. Otherwise the bot, which is still there, starts the
   * workflows for somebody who loses a role. When it throws, so does leaving.
   */
  markRoles: (change: { guildId: string; discordUserId: string; roleIds: string[] }) => Promise<void>;
  rolesBudgetMs?: number;
}

/**
 * Takes the bot out of servers. The function it returns first takes the roles
 * the bot gave off again, as many as it can in 20 seconds, and then leaves. A
 * role that can't be taken off never keeps the bot in: it stays with its
 * member. A server the bot isn't in (any more) is done.
 *
 * The function throws when leaving itself fails, and can be called again: it
 * skips the roles it already handled. The 20 seconds are for everything one
 * leaver does, so make one per account deletion, or per server for a job.
 */
export function createServerLeaver({ ownGuildId, botToken, markRoles, rolesBudgetMs = ROLES_BUDGET_MS }: ServerLeaverOptions) {
  let budgetMs = rolesBudgetMs;
  const handled = new Set<string>();

  async function takeRolesOff({ guildId, givenRoles }: ServerToLeave): Promise<void> {
    const members = new DiscordMembersClient({ guildId, botToken });
    const deadline = performance.now() + budgetMs;
    const timeLeft = () => deadline - performance.now();
    // Roles the bot can't manage here. Too many of those answers get our address blocked.
    const refused = new Set<string>();
    const takeOff = async (discordUserId: string, roleId: string) => {
      await markRoles({ guildId, discordUserId, roleIds: [roleId] });
      await members.removeRole(discordUserId, roleId, REASON);
    };

    for (const { discordUserId, roleId } of givenRoles) {
      const key = `${guildId}:${discordUserId}:${roleId}`;
      if (handled.has(key) || refused.has(roleId)) continue;

      for (;;) {
        if (timeLeft() <= 0) return;
        try {
          // A request that is still out when the time is up isn't waited for.
          await within(timeLeft(), takeOff(discordUserId, roleId));
          handled.add(key);
        } catch (error) {
          if (!(error instanceof DiscordApiError)) throw error;
          if (error instanceof DiscordRateLimitError) {
            const waitMs = error.retryAfterSeconds * 1000;
            if (waitMs >= timeLeft()) return;
            await sleep(waitMs);
            continue;
          }
          if (error.kind === "gone") handled.add(key);
          else if (error.kind === "not_allowed") refused.add(roleId);
        }
        break;
      }
    }
  }

  return async function leaveServer(server: ServerToLeave): Promise<void> {
    if (server.guildId === ownGuildId) throw new Error("The bot doesn't leave StreamWizard's own server");

    const startedAt = performance.now();
    try {
      await takeRolesOff(server);
    } finally {
      budgetMs -= performance.now() - startedAt;
    }
    await new DiscordGuildsClient({ guildId: server.guildId, botToken }).leave();
  };
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The promise, or nothing once `ms` have passed. */
async function within(ms: number, promise: Promise<void>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeUp = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, ms);
  });
  try {
    await Promise.race([promise, timeUp]);
  } finally {
    clearTimeout(timer);
  }
}
