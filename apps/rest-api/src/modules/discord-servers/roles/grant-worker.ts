import {
  DiscordApi,
  DiscordApiError,
  DiscordErrorCode,
  DiscordNotFoundError,
  DiscordRateLimitError,
} from "@repo/discord-api";
import type { RoleRefusal } from "@repo/discord-api/role-rules";
import { reportError } from "@repo/sentry";
import { createReportThrottle, errorFingerprint } from "@repo/sentry/throttle";
import { supabase } from "@repo/supabase";
import { releaseLeaverGrants } from "@repo/supabase/queries/discord/servers/role-grant-members";
import {
  type ClaimedRoleGrant,
  claimRoleGrants,
  finishGivingRole,
  finishTakingRole,
  isRoleStillWanted,
  noteRefusedRole,
  pauseRoleGrantsOf,
  pauseServerRoleGrants,
  postponeRoleGrants,
  startGivingRole,
} from "@repo/supabase/queries/discord/servers/role-grant-worker";
import { closeDeletedRoleGrants, type RoleGrantSource } from "@repo/supabase/queries/discord/servers/role-grants";
import { markRoleChanges } from "@repo/supabase/queries/discord/servers/role-marks";
import { removeServerViewer } from "@repo/supabase/queries/discord/servers/viewers";
import { TtlCache } from "@repo/ttl-cache";
import { env } from "@/env";
import { eachApart } from "@/modules/discord-servers/each-apart";
import { groupBy } from "@/modules/discord-servers/roles/group-by";
import { type ProblemPlace, problemsOver, showProblem } from "@/modules/discord-servers/roles/problems";
import { countRefusal, hasTooManyRefusals } from "@/modules/discord-servers/roles/refusals";
import { showRoleFine, showRoleRefused } from "@/modules/discord-servers/roles/role-problems";
import { whyNotGive, whyNotTake } from "@/modules/discord-servers/roles/server-roles";

// Puts the roles on and takes them off that the rest of the app asked for in
// discord_role_grants. The states are explained in the migration that makes
// that table.

/** Grants of one server in one pass, and of all servers together. */
const PER_SERVER = 20;
const PER_PASS = 200;
/** Discord takes about 10 role changes per 10 seconds in one server. Its docs don't promise a number, so a rate limit still counts. */
const CHANGE_EVERY_MS = 1_000;
/** The time one server gets in a pass. What is left is done in the next one, so a large server doesn't hold up the others. */
const SERVER_TIME_MS = 15_000;

/** After no usable answer from Discord. */
const NO_ANSWER_MS = 60_000;
/** After an answer that only a person can change: a permission, the order of the roles, somebody who isn't in the server. */
const REFUSED_MS = 15 * 60_000;

/** Shown in the server's audit log. */
const GIVE_REASONS: Record<RoleGrantSource, string> = {
  live: "The streamer is live",
  twitch: "Role for Twitch followers, subs, VIPs or moderators",
  reward: "Redeemed a channel point reward",
  workflow: "Given by a StreamWizard workflow",
  birthday: "It is their birthday",
};
const TAKE_REASON = "The reason for this role is over";

// The same failure comes back with every grant and every pass.
const allowReport = createReportThrottle({ intervalMs: 60 * 60_000 });
const report = (error: unknown, guildId: string) => {
  if (allowReport(errorFingerprint(error))) reportError(error, "discord-servers.role-grants", { guildId });
};

/** Servers we leave alone, with until when. New grants come in meanwhile, and those wait too. */
const pausedServers = new TtlCache<number>({ ttlMs: REFUSED_MS });

/** One pass over the roles that have to change. */
export async function workOnRoleGrants(signal: AbortSignal): Promise<void> {
  if (hasTooManyRefusals()) return;
  const claimed = await claimRoleGrants(supabase, { limit: PER_PASS, perServer: PER_SERVER });

  const servers = [...groupBy(claimed, (grant) => grant.guild_id)];
  await eachApart(
    servers,
    ([guildId]) => guildId,
    { context: "discord-servers.role-grants" },
    ([guildId, grants]) => workOnServer(guildId, grants, signal),
  );
}

async function workOnServer(guildId: string, grants: ClaimedRoleGrant[], signal: AbortSignal): Promise<void> {
  // StreamWizard's own server has a live role of its own and never a row here.
  if (guildId === env.DISCORD_GUILD_ID)
    throw new Error("Roles of streamers' servers don't go to StreamWizard's own server");

  const pausedUntil = pausedServers.get(guildId);
  if (pausedUntil) return pauseServerRoleGrants(supabase, guildId, new Date(pausedUntil));

  const server = new ServerRound(guildId);
  const endsAt = Date.now() + SERVER_TIME_MS;
  for (const [index, grant] of grants.entries()) {
    if (signal.aborted || Date.now() > endsAt || hasTooManyRefusals()) {
      return postponeRoleGrants(
        supabase,
        grants.slice(index).map((left) => left.id),
        new Date(),
      );
    }
    if ((await server.workOn(grant)) === "stop") return;
  }
}

/** The grants of one server in one pass, one after the other. */
class ServerRound {
  private readonly members: DiscordApi["members"];
  /** Roles that were refused and people who aren't in the server: the rest of their grants is settled already. */
  private readonly settled = new Set<string>();
  private lastChangeAt = 0;

  constructor(private readonly guildId: string) {
    this.members = new DiscordApi({ guildId }).members;
  }

  /** "stop": the whole server waits, and its grants know until when. */
  async workOn(grant: ClaimedRoleGrant): Promise<"go_on" | "stop"> {
    if (this.settled.has(grant.discord_user_id) || this.settled.has(this.roleKey(grant))) return "go_on";
    try {
      return grant.state === "give" ? await this.give(grant) : await this.take(grant);
    } catch (error) {
      return this.failed(grant, error);
    }
  }

  private async give(grant: ClaimedRoleGrant): Promise<"go_on" | "stop"> {
    const { role_id: roleId, discord_user_id: discordUserId } = grant;
    const refusal = await whyNotGive(this.guildId, roleId, grant.rule_id);
    if (refusal) return this.roleRefused(grant, refusal);

    const roleIds = await this.members.getRoleIds(discordUserId);
    if (!roleIds) return this.memberGone(grant);
    const hasRole = roleIds.includes(roleId);
    if (!hasRole) {
      await this.waitForTurn();
      await this.mark(grant);
    }
    const started = await startGivingRole(supabase, grant, hasRole);
    if (!started) return "go_on";
    if (!hasRole) await this.putOn(started);
    await finishGivingRole(supabase, started);
    await showRoleFine(this.placeOf(grant));
    if (grant.source === "live") await problemsOver(this.placeOf(grant), ["streamer_not_in_server"]);
    return "go_on";
  }

  private async putOn(grant: ClaimedRoleGrant): Promise<void> {
    try {
      const reason = GIVE_REASONS[grant.source as RoleGrantSource];
      await this.members.assignRole(grant.discord_user_id, grant.role_id, reason);
    } catch (error) {
      // Without an answer the role can be on. Any other one says that it isn't.
      if (error instanceof DiscordApiError && error.kind !== "unavailable") {
        await noteRefusedRole(supabase, grant).catch((failure: unknown) => report(failure, this.guildId));
      }
      throw error;
    }
  }

  private async take(grant: ClaimedRoleGrant): Promise<"go_on" | "stop"> {
    const { role_id: roleId, discord_user_id: discordUserId } = grant;
    const refusal = await whyNotTake(this.guildId, roleId);
    if (refusal) return this.roleRefused(grant, refusal);

    await this.waitForTurn();
    if (await isRoleStillWanted(supabase, grant)) {
      await postponeRoleGrants(supabase, [grant.id], new Date(Date.now() + NO_ANSWER_MS));
      return "go_on";
    }
    await this.mark(grant);
    await this.members.removeRole(discordUserId, roleId, TAKE_REASON);
    await finishTakingRole(supabase, grant);
    await showRoleFine(this.placeOf(grant));
    return "go_on";
  }

  /** Until the next role change of this server may be sent. */
  private async waitForTurn(): Promise<void> {
    const wait = this.lastChangeAt + CHANGE_EVERY_MS - Date.now();
    if (wait > 0) await Bun.sleep(wait);
    this.lastChangeAt = Date.now();
  }

  /** Tells the bot that the change it is about to see is ours. Without it the role isn't changed. */
  private mark(grant: ClaimedRoleGrant): Promise<void> {
    return markRoleChanges(supabase, {
      guildId: this.guildId,
      discordUserId: grant.discord_user_id,
      roleIds: [grant.role_id],
    });
  }

  /** Our own rule, or a role the bot can't change: known without asking Discord to do it. */
  private async roleRefused(grant: ClaimedRoleGrant, refusal: RoleRefusal): Promise<"go_on" | "stop"> {
    if (refusal === "bot_unknown") return this.pause(NO_ANSWER_MS);
    if (refusal === "bot_no_manage_roles") return this.botRefused(grant);

    this.settled.add(this.roleKey(grant));
    // A rule can get another role, so what it still has to give waits for that.
    if (refusal === "missing" && (grant.state === "take" || grant.source === "workflow")) {
      await closeDeletedRoleGrants(supabase, this.guildId, grant.role_id);
      return "go_on";
    }
    const { role_id: roleId, state } = grant;
    await pauseRoleGrantsOf(supabase, { guildId: this.guildId, roleId, state }, new Date(Date.now() + REFUSED_MS));
    await showRoleRefused(this.placeOf(grant), refusal);
    return "go_on";
  }

  private async botRefused(grant: ClaimedRoleGrant): Promise<"stop"> {
    await this.pause(REFUSED_MS);
    await showRoleRefused(this.placeOf(grant), "bot_no_manage_roles");
    return "stop";
  }

  private async memberGone(grant: ClaimedRoleGrant): Promise<"go_on"> {
    if (grant.source === "live" && grant.state === "give") {
      // Their live role is asked for again as long as they stream, so it waits
      // instead of ending. They can still join.
      await postponeRoleGrants(supabase, [grant.id], new Date(Date.now() + REFUSED_MS));
      await showProblem(this.placeOf(grant), "streamer_not_in_server");
      return "go_on";
    }
    this.settled.add(grant.discord_user_id);
    await removeServerViewer(supabase, this.guildId, grant.discord_user_id);
    await releaseLeaverGrants(supabase, this.guildId, grant.discord_user_id);
    return "go_on";
  }

  private async failed(grant: ClaimedRoleGrant, error: unknown): Promise<"go_on" | "stop"> {
    countRefusal(error);
    if (error instanceof DiscordNotFoundError) {
      switch (error.code) {
        case DiscordErrorCode.UnknownMember: // Or they deleted their Discord account.
          return this.memberGone(grant);
        case DiscordErrorCode.UnknownRole:
          return this.roleRefused(grant, "missing");
        case DiscordErrorCode.UnknownGuild: // The bot isn't in the server any more. The bot itself notes that.
          return this.pause(REFUSED_MS);
      }
    }
    if (error instanceof DiscordRateLimitError) return this.pause(error.retryAfterSeconds * 1000);
    if (error instanceof DiscordApiError && error.kind === "not_allowed") return this.botRefused(grant);
    if (error instanceof DiscordApiError && error.kind === "unavailable") {
      report(error, this.guildId);
      return this.pause(NO_ANSWER_MS);
    }
    // Only this grant: the others may be fine.
    report(error, this.guildId);
    await postponeRoleGrants(supabase, [grant.id], new Date(Date.now() + REFUSED_MS));
    return "go_on";
  }

  private async pause(ms: number): Promise<"stop"> {
    const until = Date.now() + ms;
    pausedServers.set(this.guildId, until, { expiresAt: until });
    await pauseServerRoleGrants(supabase, this.guildId, new Date(until));
    return "stop";
  }

  private roleKey = ({ state, role_id: roleId }: ClaimedRoleGrant): string => `${state}:${roleId}`;

  private placeOf({ source, state, rule_id: ruleId, role_id: roleId }: ClaimedRoleGrant): ProblemPlace {
    const feature = source === "live" ? "live_role" : source === "birthday" ? "birthdays" : "twitch_roles";
    // A role that comes off can be one the streamer no longer has chosen anywhere.
    if (state === "take") return { guildId: this.guildId, feature, subjectId: roleId };
    return { guildId: this.guildId, feature, subjectId: source === "live" || source === "birthday" ? undefined : (ruleId ?? roleId) };
  }
}

/** For tests. */
export const forgetPausedServers = (): void => pausedServers.clear();
