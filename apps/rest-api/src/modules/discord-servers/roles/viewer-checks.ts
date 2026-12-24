import { createReportThrottle, errorFingerprint } from "@repo/sentry/throttle";
import { supabase } from "@repo/supabase";
import { applyTwitchAnswers } from "@repo/supabase/queries/discord/servers/role-grants";
import { type DiscordRoleRule, listRoleRules } from "@repo/supabase/queries/discord/servers/role-rules";
import { getServer } from "@repo/supabase/queries/discord/servers/servers";
import { getServerSettings } from "@repo/supabase/queries/discord/servers/settings";
import {
  type ClaimedServerViewer,
  claimServerViewers,
  finishViewerChecks,
  rescheduleViewerChecks,
} from "@repo/supabase/queries/discord/servers/viewers";
import { reportBroadcasterError } from "@repo/supabase/queries/users/broadcaster-error";
import { getTwitchLinkByUserId, type TwitchLink } from "@repo/supabase/queries/users/user";
import { retry } from "@/lib/retry";
import { eachApart } from "@/modules/discord-servers/each-apart";
import { groupBy } from "@/modules/discord-servers/roles/group-by";
import { problemsOver, showProblem } from "@/modules/discord-servers/roles/problems";
import {
  type AskedKind,
  askTwitch,
  type KindAnswer,
  type Outcome,
  outcomeOf,
  ruleApplies,
  VIEWERS_PER_ROUND,
} from "@/modules/discord-servers/roles/twitch-answers";
import { isGranted } from "@/modules/discord-servers/roles/twitch-scopes";

// Asks Twitch what the linked viewers of streamers' servers are: follower, sub,
// VIP or moderator. Their roles follow from the answers; grant-worker.ts puts
// them on and takes them off. What Twitch didn't answer changes nothing.
//
// Twitch gives every channel's own token 800 points a minute, shared with
// everything else we do for that streamer. This takes at most 103 of them per
// round of 20 seconds: one per viewer for followers, and one per list. That is
// 309 a minute, and 618 while two copies run during a deploy.

const VIEWERS_PER_PASS = 1_000;
const NEXT_CHECK_MS = 15 * 60_000;
/** So the viewers of a server don't all come back in the same round. */
const NEXT_CHECK_SPREAD_MS = 2 * 60_000;
/** After no answer. */
const TRY_AGAIN_MS = 2 * 60_000;
/** Waits between tries for the one step that no later round makes up for. */
const RETRY_DELAYS_MS = [1_000, 5_000];

const CONTEXT = "discord-servers.viewer-checks";
const allowReport = createReportThrottle({ intervalMs: 60 * 60_000 });

type AskedRule = DiscordRoleRule & { kind: AskedKind };
const isAsked = (rule: DiscordRoleRule): rule is AskedRule => rule.kind !== "reward";

/** The claimed viewers of one server, with what decides about their roles. */
interface ServerRound {
  guildId: string;
  twitch: TwitchLink;
  rules: AskedRule[];
  viewers: ClaimedServerViewer[];
}

/** One pass over the viewers whose turn it is. */
export async function checkViewers(signal: AbortSignal): Promise<void> {
  const claimed = await claimServerViewers(supabase, { limit: VIEWERS_PER_PASS, perServer: VIEWERS_PER_ROUND });
  const byServer = [...groupBy(claimed, (viewer) => viewer.guild_id)];

  const rounds: ServerRound[] = [];
  await eachApart(
    byServer,
    ([guildId]) => guildId,
    { context: CONTEXT },
    async ([guildId, viewers]) => {
      const [server, rules] = await Promise.all([getServer(supabase, guildId), listRoleRules(supabase, guildId)]);
      const twitch = server && (await getTwitchLinkByUserId(supabase, server.user_id));
      if (twitch) rounds.push({ guildId, twitch, rules: rules.filter(isAsked), viewers });
      else await leaveServer(guildId, "twitch_not_connected");
    },
  );

  // Per channel, because its servers share the channel's limit at Twitch.
  const channels = [...groupBy(rounds, ({ twitch }) => twitch.twitch_user_id)];
  await eachApart(
    channels,
    ([, [first]]) => first?.guildId ?? "",
    { context: CONTEXT },
    ([broadcasterId, ofChannel]) => (signal.aborted ? giveBack(ofChannel) : checkChannel(broadcasterId, ofChannel)),
  );
}

/** The process stops: the next one can start on these right away. */
async function giveBack(rounds: ServerRound[]): Promise<void> {
  for (const { guildId, viewers } of rounds)
    await finishViewerChecks(supabase, guildId, discordIds(viewers), new Date());
}

/** Nobody of this server can be asked about, and only the streamer can change that. */
async function leaveServer(guildId: string, problem: "twitch_not_connected" | "twitch_login_expired"): Promise<void> {
  await rescheduleViewerChecks(supabase, guildId, new Date(Date.now() + NEXT_CHECK_MS));
  await showProblem({ guildId, feature: "twitch_roles" }, problem);
}

async function checkChannel(broadcasterId: string, all: ServerRound[]): Promise<void> {
  // Every server gets its share, so a large one doesn't keep the others waiting.
  const share = Math.max(1, Math.floor(VIEWERS_PER_ROUND / all.length));
  const rounds = all.map((round) => ({ ...round, viewers: round.viewers.slice(0, share) }));
  await giveBack(all.map((round) => ({ ...round, viewers: round.viewers.slice(share) })));

  const kinds = new Set(rounds.flatMap(({ rules }) => rules.map((rule) => rule.kind)));
  const scopes = all[0]?.twitch.twitch_scopes ?? null;
  const viewerIds = [...new Set(rounds.flatMap(({ viewers }) => viewers.map((viewer) => viewer.twitch_user_id)))];
  const answers = await askTwitch(
    broadcasterId,
    viewerIds,
    [...kinds].filter((kind) => isGranted(kind, scopes)),
  );

  const outcomes = new Map([...answers].map(([kind, answer]) => [kind, outcomeOf(kind, answer)]));
  for (const [kind, { error }] of answers) {
    if (outcomes.get(kind) === "no_answer") reportNoAnswer(broadcasterId, error);
  }

  await eachApart(
    rounds,
    ({ guildId }) => guildId,
    { context: CONTEXT },
    async (round) => {
      const isCurrent = await applyAnswers(round, answers);
      for (const lost of ["twitch_not_connected", "twitch_login_expired"] as const) {
        if ([...outcomes.values()].includes(lost)) return leaveServer(round.guildId, lost);
      }
      const isDone = round.rules.every(({ kind }) => outcomes.get(kind) !== "no_answer");
      const wait = isDone ? NEXT_CHECK_MS + Math.random() * NEXT_CHECK_SPREAD_MS : TRY_AGAIN_MS;
      const nextCheckAt = new Date(isCurrent ? Date.now() + wait : Date.now());
      await finishViewerChecks(supabase, round.guildId, discordIds(round.viewers), nextCheckAt);
      await showOutcomes(round, outcomes);
    },
  );
}

function reportNoAnswer(broadcasterId: string, error: unknown): void {
  if (allowReport(errorFingerprint(error))) reportBroadcasterError(supabase, error, CONTEXT, broadcasterId);
}

/**
 * Saves what the answers mean for everybody's roles. The streamer can have
 * changed the rules while we asked, so those are looked at again after it.
 * False when they aren't the same any more: these viewers are due again now.
 */
async function applyAnswers(round: ServerRound, answers: ReadonlyMap<AskedKind, KindAnswer>): Promise<boolean> {
  const { guildId, rules, viewers } = round;
  let failure: unknown;
  try {
    await applyTwitchAnswers(
      supabase,
      guildId,
      rules.flatMap((rule) =>
        viewers.flatMap(({ discord_user_id: discordUserId, twitch_user_id: twitchUserId }) => {
          const standing = answers.get(rule.kind)?.viewers.get(twitchUserId);
          return standing === undefined
            ? []
            : [{ rule, discordUserId, twitchUserId, applies: ruleApplies(rule, standing) }];
        }),
      ),
    );
  } catch (error) {
    // Part of it can be saved. A rule that was deleted fails too.
    failure = error;
  }
  const isCurrent = await retry(() => endDeletedRules(round), RETRY_DELAYS_MS);
  if (failure && isCurrent) throw failure;
  return isCurrent;
}

/**
 * What was switched off or deleted meanwhile has ended its roles already, and
 * nobody looks at them after this: what we just saved for it ends here. False
 * when the server has other rules now than this round started with.
 */
async function endDeletedRules({ guildId, rules, viewers }: ServerRound): Promise<boolean> {
  const [settings, saved] = await Promise.all([getServerSettings(supabase, guildId), listRoleRules(supabase, guildId)]);
  const now = settings?.twitch_roles_enabled ? saved.filter(isAsked) : [];
  const roleOf = new Map(now.map((rule) => [rule.id, rule.role_id]));

  const deleted = rules.filter((rule) => !roleOf.has(rule.id));
  if (deleted.length > 0) {
    await applyTwitchAnswers(
      supabase,
      guildId,
      deleted.flatMap((rule) =>
        viewers.map((viewer) => ({
          rule,
          discordUserId: viewer.discord_user_id,
          twitchUserId: viewer.twitch_user_id,
          applies: false,
        })),
      ),
    );
  }
  return now.length === rules.length && rules.every((rule) => roleOf.get(rule.id) === rule.role_id);
}

/**
 * What Twitch did or didn't want to tell, on the dashboard. Without an answer
 * that stays as it was. A missing permission that we knew of before asking is
 * up to check-roles.ts.
 */
async function showOutcomes({ guildId, rules }: ServerRound, outcomes: ReadonlyMap<AskedKind, Outcome>): Promise<void> {
  const place = { guildId, feature: "twitch_roles" } as const;
  if ([...outcomes.values()].includes("answered")) {
    await problemsOver(place, ["twitch_not_connected", "twitch_login_expired"]);
  }
  for (const rule of rules) {
    const outcome = outcomes.get(rule.kind) ?? "no_answer";
    if (outcome === "no_answer") continue;
    const ofRule = { ...place, subjectId: rule.id };
    if (outcome === "answered") await problemsOver(ofRule, ["not_affiliate", "twitch_permission_missing"]);
    else await showProblem(ofRule, outcome);
  }
}

const discordIds = (viewers: ClaimedServerViewer[]): string[] => viewers.map((viewer) => viewer.discord_user_id);
