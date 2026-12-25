import { spyOn } from "bun:test";
import * as discordQueries from "@repo/supabase/queries/discord/discord";
import * as liveGrantQueries from "@repo/supabase/queries/discord/servers/live-role-grants";
import * as problemQueries from "@repo/supabase/queries/discord/servers/problems";
import * as reservedQueries from "@repo/supabase/queries/discord/servers/reserved-roles";
import * as memberQueries from "@repo/supabase/queries/discord/servers/role-grant-members";
import * as workerQueries from "@repo/supabase/queries/discord/servers/role-grant-worker";
import * as grantQueries from "@repo/supabase/queries/discord/servers/role-grants";
import * as markQueries from "@repo/supabase/queries/discord/servers/role-marks";
import * as ruleQueries from "@repo/supabase/queries/discord/servers/role-rules";
import * as serverQueries from "@repo/supabase/queries/discord/servers/servers";
import * as settingsQueries from "@repo/supabase/queries/discord/servers/settings";
import * as viewerQueries from "@repo/supabase/queries/discord/servers/viewers";
import * as liveQueries from "@repo/supabase/queries/stream/live-status";
import * as userQueries from "@repo/supabase/queries/users/user";

// The tables behind the roles, in memory, with the queries on them. It does
// what the claim functions and end_discord_grants() do in the database; those
// have tests of their own there.

type Grant = grantQueries.DiscordRoleGrant;
type Rule = ruleQueries.DiscordRoleRule;

export interface ServerRow {
  guildId: string;
  userId: string;
  addedBy: string | null;
  isActive: boolean;
  isRemoved: boolean;
  liveRoleId: string | null;
  liveRole: boolean;
  twitchRoles: boolean;
}
export interface ViewerRow {
  guildId: string;
  discordId: string;
  twitchId: string;
  nextCheckAt: number;
  claimedAt: number | null;
}

const OPEN = ["waiting", "give", "active"];
const STALE_MS = 5 * 60_000;
const iso = (at: number | Date) => new Date(at).toISOString();
const isFree = (claimedAt: number | null) => claimedAt === null || claimedAt <= Date.now() - STALE_MS;

export function createDatabase() {
  const db = {
    servers: [] as ServerRow[],
    rules: [] as Rule[],
    grants: [] as Grant[],
    viewers: [] as ViewerRow[],
    /** As "1 twitch_roles rule-1 role_gone", with when it was written last. */
    problems: new Map<string, number>(),
    marks: [] as string[],
    /** Per StreamWizard account: their channel and what they let us read. */
    twitch: new Map<string, { id: string; scopes: string[] | null }>(),
    discordOf: new Map<string, string>(),
    /** Per channel, the stream that is on. */
    live: new Map<string, string>(),
    reserved: [] as string[],
    /** Called for each query that changes something or claims; throw to be a database that is down. */
    onQuery: (_name: string) => {},
  };
  let ids = 0;

  const server = (guildId: string) => db.servers.find((row) => row.guildId === guildId);
  const find = (id: string) => db.grants.find((grant) => grant.id === id);

  const addGrant = (values: Partial<Grant>): Grant => {
    const now = iso(Date.now());
    const grant: Grant = {
      id: `grant-${++ids}`,
      guild_id: "1",
      discord_user_id: null,
      twitch_user_id: null,
      role_id: "10",
      source: "reward",
      rule_id: null,
      source_key: `test:${ids}`,
      state: "give",
      already_had: null,
      grant_days: null,
      give_before: null,
      expires_at: null,
      attempts: 0,
      claimed_at: null,
      next_attempt_at: now,
      changed_at: now,
      created_at: now,
      updated_at: now,
      ...values,
    };
    db.grants.push(grant);
    return grant;
  };

  function end(grants: Grant[]): number {
    for (const grant of grants) {
      const untouched =
        grant.state === "waiting" || (grant.state === "give" && grant.attempts === 0 && grant.already_had === null);
      if (untouched) db.grants.splice(db.grants.indexOf(grant), 1);
      else if (OPEN.includes(grant.state)) {
        Object.assign(grant, {
          state: grant.already_had === false ? "take" : "done",
          attempts: 0,
          next_attempt_at: iso(Date.now()),
        });
      }
    }
    return grants.length;
  }

  const endOpen = (isOver: (grant: Grant) => boolean) =>
    end(db.grants.filter((grant) => OPEN.includes(grant.state) && isOver(grant)));

  function request(values: Partial<Grant> & { source_key: string }): void {
    const known = db.grants.find((grant) => grant.source_key === values.source_key);
    if (known && OPEN.includes(known.state)) return;
    if (known?.state === "take")
      return void Object.assign(known, { state: "give", attempts: 0, next_attempt_at: iso(Date.now()) });
    if (known) db.grants.splice(db.grants.indexOf(known), 1);
    addGrant(values);
  }

  function claimGrants(limit: number, perServer: number): Grant[] {
    const now = Date.now();
    for (const grant of db.grants) {
      const viewer = db.viewers.find(
        (row) =>
          row.guildId === grant.guild_id &&
          (row.discordId === grant.discord_user_id || row.twitchId === grant.twitch_user_id),
      );
      if (grant.state === "waiting" && viewer && server(grant.guild_id)?.isActive) {
        Object.assign(grant, {
          state: "give",
          discord_user_id: viewer.discordId,
          already_had: null,
          attempts: 0,
          next_attempt_at: iso(now),
        });
      }
    }
    end(
      db.grants.filter(
        (grant) => OPEN.includes(grant.state) && grant.expires_at !== null && Date.parse(grant.expires_at) <= now,
      ),
    );

    const places = new Map<string, number>();
    const due = db.grants
      .filter((grant) => ["give", "take"].includes(grant.state) && Date.parse(grant.next_attempt_at) <= now)
      .filter((grant) => isFree(grant.claimed_at === null ? null : Date.parse(grant.claimed_at)))
      .filter(
        (grant) => !server(grant.guild_id)?.isRemoved && (grant.state === "take" || server(grant.guild_id)?.isActive),
      )
      .sort((a, b) => Date.parse(a.next_attempt_at) - Date.parse(b.next_attempt_at))
      .filter((grant) => {
        const place = (places.get(grant.guild_id) ?? 0) + 1;
        places.set(grant.guild_id, place);
        return place <= perServer;
      })
      .slice(0, limit);
    for (const grant of due) Object.assign(grant, { claimed_at: iso(now), attempts: grant.attempts + 1 });
    return due.map((grant) => ({ ...grant }));
  }

  /** Changes a claimed grant when it is still in this state. */
  function change(claimed: { id: string }, state: string, values: Partial<Grant>): Grant | null {
    const grant = find(claimed.id);
    if (grant?.state === state) return { ...Object.assign(grant, values) };
    if (grant) grant.claimed_at = null;
    return null;
  }
  const others = (grant: Grant, states: string[]) =>
    db.grants.filter(
      (row) =>
        row.guild_id === grant.guild_id &&
        row.discord_user_id === grant.discord_user_id &&
        row.role_id === grant.role_id &&
        states.includes(row.state),
    );
  const pause = (grants: Grant[], at: Date) => {
    for (const grant of grants) Object.assign(grant, { next_attempt_at: iso(at), claimed_at: null });
  };
  const inState = (guildId: string, states: string[]) =>
    db.grants.filter((grant) => grant.guild_id === guildId && states.includes(grant.state));
  const problemKey = (guildId: string, feature: string, subjectId: string, code: string) =>
    [guildId, feature, subjectId, code].filter(Boolean).join(" ");

  const activeServers = (feature?: string, userId?: string) =>
    db.servers
      .filter((row) => row.isActive && (!userId || row.userId === userId))
      .filter((row) => (feature === "live_role" ? row.liveRole : feature === "twitch_roles" ? row.twitchRoles : true))
      .map((row) => ({
        server: { guild_id: row.guildId, user_id: row.userId, added_by_discord_user_id: row.addedBy },
        settings: {
          live_role_enabled: row.liveRole,
          live_role_id: row.liveRoleId,
          twitch_roles_enabled: row.twitchRoles,
        },
        broadcasterId: db.twitch.get(row.userId)?.id ?? null,
      }));

  /** Puts these tables behind the real queries, for one test. */
  function connect(): void {
    // Only the columns the roles look at are in these rows, which the row types can't say.
    const answer = <T>(name: string, value: () => T): never => {
      db.onQuery(name);
      return value() as never;
    };

    spyOn(serverQueries, "listActiveServers").mockImplementation(async (_, { feature, userId } = {}) =>
      answer("listActiveServers", () => activeServers(feature, userId)),
    );
    spyOn(serverQueries, "getServer").mockImplementation(async (_, guildId) =>
      answer("getServer", () => ({ user_id: server(guildId)?.userId })),
    );
    spyOn(settingsQueries, "getServerSettings").mockImplementation(async (_, guildId) =>
      answer("getServerSettings", () => {
        const row = server(guildId);
        return row ? { twitch_roles_enabled: row.twitchRoles } : null;
      }),
    );
    spyOn(discordQueries, "getDiscordUserIdForUser").mockImplementation(
      async (_, userId) => db.discordOf.get(userId) ?? null,
    );
    spyOn(userQueries, "getTwitchLinkByUserId").mockImplementation(async (_, userId) => {
      const link = db.twitch.get(userId);
      return link ? { twitch_user_id: link.id, twitch_scopes: link.scopes } : null;
    });
    spyOn(liveQueries, "getLiveBroadcasters").mockImplementation(async () =>
      answer("getLiveBroadcasters", () =>
        [...db.live].map(([broadcaster_id, stream_id]) => ({ broadcaster_id, stream_id })),
      ),
    );
    spyOn(liveQueries, "getLiveStream").mockImplementation(async (_, broadcasterId) => {
      const streamId = db.live.get(broadcasterId);
      return streamId ? { streamId, startedAt: new Date() } : null;
    });
    spyOn(ruleQueries, "listRoleRules").mockImplementation(async (_, guildId) =>
      db.rules.filter((rule) => rule.guild_id === guildId),
    );
    spyOn(reservedQueries, "listReservedRoleIds").mockImplementation(async () => db.reserved);
    spyOn(markQueries, "markRoleChanges").mockImplementation(async (_, { guildId, discordUserId, roleIds }) => {
      db.onQuery("markRoleChanges");
      for (const roleId of roleIds) db.marks.push(`${guildId} ${discordUserId} ${roleId}`);
    });

    spyOn(problemQueries, "listProblems").mockImplementation(async (_, guildId) =>
      answer("listProblems", () =>
        [...stored]
          .filter(([, row]) => row.guild_id === guildId)
          .map(([key, row]) => ({ ...row, last_seen_at: iso(db.problems.get(key) ?? 0) })),
      ),
    );
    spyOn(problemQueries, "reportProblem").mockImplementation(async (_, { guildId, feature, subjectId = "", code }) => {
      db.onQuery("reportProblem");
      const key = problemKey(guildId, feature, subjectId, code);
      stored.set(key, { guild_id: guildId, feature, subject_id: subjectId, code });
      db.problems.set(key, Date.now());
    });
    spyOn(problemQueries, "clearProblems").mockImplementation(
      async (_, { guildId, feature, subjectId = "", code = "" }) => {
        const key = problemKey(guildId, feature, subjectId, code);
        stored.delete(key);
        db.problems.delete(key);
      },
    );

    spyOn(grantQueries, "requestLiveRole").mockImplementation(
      async (_, { guildId, streamId, discordUserId, roleId }) => {
        db.onQuery("requestLiveRole");
        request({
          guild_id: guildId,
          discord_user_id: discordUserId,
          role_id: roleId,
          source: "live",
          source_key: `live:${guildId}:${streamId}:${roleId}`,
        });
      },
    );
    spyOn(liveGrantQueries, "listOpenLiveRoleGrants").mockImplementation(async () =>
      answer("listOpenLiveRoleGrants", () =>
        db.grants
          .filter((grant) => grant.source === "live" && OPEN.includes(grant.state))
          .map((grant) => ({
            id: grant.id,
            guildId: grant.guild_id,
            discordUserId: grant.discord_user_id,
            roleId: grant.role_id,
            streamId: grant.source_key.split(":")[2],
          })),
      ),
    );
    spyOn(liveGrantQueries, "endRoleGrantsById").mockImplementation(async (_, wanted) =>
      end(wanted.flatMap((id) => find(id) ?? [])),
    );
    spyOn(grantQueries, "endRoleGrants").mockImplementation(async (_, { guildId, sources = [] }) =>
      endOpen((grant) => grant.guild_id === guildId && sources.some((source) => source === grant.source)),
    );
    spyOn(grantQueries, "closeDeletedRoleGrants").mockImplementation(async (_, guildId, roleId) => {
      for (const grant of inState(guildId, [...OPEN, "take"])) if (grant.role_id === roleId) grant.state = "done";
    });
    spyOn(grantQueries, "applyTwitchAnswers").mockImplementation(async (_, guildId, answers) => {
      db.onQuery("applyTwitchAnswers");
      for (const { rule, discordUserId, twitchUserId, applies } of answers) {
        const reason = `twitch:${rule.id}:${discordUserId}:`;
        const source_key = `${reason}${rule.role_id}`;
        if (applies)
          request({
            guild_id: guildId,
            discord_user_id: discordUserId,
            twitch_user_id: twitchUserId,
            role_id: rule.role_id,
            source: "twitch",
            rule_id: rule.id,
            source_key,
          });
        // Also for the role the rule had before.
        endOpen((grant) => grant.source_key.startsWith(reason) && !(applies && grant.source_key === source_key));
      }
    });

    spyOn(workerQueries, "claimRoleGrants").mockImplementation(async (_, { limit = 50, perServer = 25 } = {}) =>
      answer("claimRoleGrants", () => claimGrants(limit, perServer)),
    );
    spyOn(workerQueries, "startGivingRole").mockImplementation(async (_, grant, hasRole) => {
      const gaveBefore = others(grant, ["give", "active", "take"]).some((row) => row.already_had === false);
      return change(grant, "give", { already_had: hasRole && !gaveBefore }) as typeof grant | null;
    });
    spyOn(workerQueries, "finishGivingRole").mockImplementation(async (_, grant) => {
      db.onQuery("finishGivingRole");
      const expires_at =
        grant.expires_at ?? (grant.grant_days === null ? null : iso(Date.now() + grant.grant_days * 86_400_000));
      return change(grant, "give", { state: "active", expires_at, attempts: 0, claimed_at: null }) !== null;
    });
    spyOn(workerQueries, "noteRefusedRole").mockImplementation(async (_, { id }) => {
      db.onQuery("noteRefusedRole");
      const grant = find(id);
      if (grant?.state === "give") grant.already_had = null;
      if (grant?.state === "take") Object.assign(grant, { state: "done", claimed_at: null });
    });
    spyOn(workerQueries, "isRoleStillWanted").mockImplementation(
      async (_, grant) =>
        others(grant, server(grant.guild_id)?.isActive ? ["give", "active"] : ["active"]).length > 0,
    );
    spyOn(workerQueries, "finishTakingRole").mockImplementation(
      async (_, grant) => change(grant, "take", { state: "done", claimed_at: null }) !== null,
    );
    spyOn(workerQueries, "postponeRoleGrants").mockImplementation(async (_, wanted, at) =>
      pause(
        wanted.flatMap((id) => find(id) ?? []),
        at,
      ),
    );
    spyOn(workerQueries, "pauseServerRoleGrants").mockImplementation(async (_, guildId, at) =>
      pause(inState(guildId, ["give", "take"]), at),
    );
    spyOn(workerQueries, "pauseRoleGrantsOf").mockImplementation(async (_, { guildId, roleId, state }, at) =>
      pause(
        inState(guildId, [state]).filter((grant) => grant.role_id === roleId),
        at,
      ),
    );
    spyOn(memberQueries, "releaseLeaverGrants").mockImplementation(async (_, guildId, discordId) => {
      for (const grant of inState(guildId, [...OPEN, "take"])) {
        if (grant.discord_user_id !== discordId) continue;
        const waits = ["reward", "workflow"].includes(grant.source) && grant.state !== "take";
        Object.assign(grant, { state: waits ? "waiting" : "done", already_had: null, claimed_at: null });
      }
    });

    spyOn(viewerQueries, "removeServerViewer").mockImplementation(async (_, guildId, discordId) => {
      db.viewers = db.viewers.filter((viewer) => viewer.guildId !== guildId || viewer.discordId !== discordId);
    });
    spyOn(viewerQueries, "claimServerViewers").mockImplementation(async (_, { limit = 500, perServer = 100 } = {}) =>
      answer("claimServerViewers", () => {
        const places = new Map<string, number>();
        const due = db.viewers
          .filter((viewer) => viewer.nextCheckAt <= Date.now() && isFree(viewer.claimedAt))
          .filter(
            ({ guildId }) =>
              server(guildId)?.isActive &&
              server(guildId)?.twitchRoles &&
              db.rules.some((rule) => rule.guild_id === guildId && rule.kind !== "reward"),
          )
          .sort((a, b) => a.nextCheckAt - b.nextCheckAt)
          .filter(({ guildId }) => {
            places.set(guildId, (places.get(guildId) ?? 0) + 1);
            return (places.get(guildId) ?? 0) <= perServer;
          })
          .slice(0, limit);
        for (const viewer of due) viewer.claimedAt = Date.now();
        return due.map((viewer) => ({
          guild_id: viewer.guildId,
          discord_user_id: viewer.discordId,
          twitch_user_id: viewer.twitchId,
          twitch_login: viewer.twitchId,
        }));
      }),
    );
    const checkAt = (viewers: ViewerRow[], at: Date) => {
      for (const viewer of viewers) Object.assign(viewer, { nextCheckAt: at.getTime(), claimedAt: null });
    };
    spyOn(viewerQueries, "finishViewerChecks").mockImplementation(async (_, guildId, discordIds, at) => {
      const done = new Set(discordIds);
      checkAt(
        db.viewers.filter((viewer) => viewer.guildId === guildId && done.has(viewer.discordId)),
        at,
      );
    });
    spyOn(viewerQueries, "rescheduleViewerChecks").mockImplementation(async (_, guildId, at) =>
      checkAt(
        db.viewers.filter((viewer) => viewer.guildId === guildId),
        at,
      ),
    );
  }
  const stored = new Map<string, { guild_id: string; feature: string; subject_id: string; code: string }>();

  return Object.assign(db, {
    connect,
    addGrant,
    addServer: (guildId: string, values: Partial<ServerRow> = {}): ServerRow => {
      const row = {
        guildId,
        userId: `user-${guildId}`,
        addedBy: "1",
        isActive: true,
        isRemoved: false,
        liveRoleId: "10",
        liveRole: false,
        twitchRoles: false,
        ...values,
      };
      db.servers.push(row);
      return row;
    },
    addRule: (values: Partial<Rule> & Pick<Rule, "id" | "kind">): Rule => {
      const now = iso(Date.now());
      const rule = {
        guild_id: "1",
        sub_tier: null,
        reward_id: null,
        reward_title: null,
        role_id: "10",
        grant_days: null,
        created_at: now,
        updated_at: now,
        ...values,
      };
      db.rules.push(rule);
      return rule;
    },
    /** A viewer who linked their accounts and is in the server. Their Twitch id is "t-" and their Discord id. */
    addViewer: (guildId: string, discordId: string) =>
      void db.viewers.push({
        guildId,
        discordId,
        twitchId: `t-${discordId}`,
        nextCheckAt: Date.now(),
        claimedAt: null,
      }),
    /** The streamer turns the roles for Twitch off. */
    turnOffTwitchRoles: (guildId: string): void => {
      const row = server(guildId);
      if (row) row.twitchRoles = false;
      endOpen((grant) => grant.guild_id === guildId && grant.source === "twitch");
    },
    /** The streamer deletes a rule. What it gave comes off. */
    deleteRule: (id: string): void => {
      db.rules = db.rules.filter((rule) => rule.id !== id);
      endOpen((grant) => grant.rule_id === id);
    },
    /** What the dashboard shows. */
    shown: (): string[] => [...db.problems.keys()].sort(),
  });
}
