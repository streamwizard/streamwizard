import { isHttpClientError } from "@repo/sentry/safe-error";
import type { DiscordRoleRule, RoleRuleKind } from "@repo/supabase/queries/discord/servers/role-rules";
import { isNoTwitchLink } from "@repo/supabase/queries/twitch/tokens";
import { TwitchApi } from "@repo/twitch-api";
import type { RoleProblem } from "@/modules/discord-servers/roles/problems";

export type AskedKind = Exclude<RoleRuleKind, "reward">;

/** What a viewer is on the channel: "yes", the tier of their sub, or false. */
type Standing = string | false;

export interface KindAnswer {
  /** Per viewer. Who isn't in here couldn't be asked about: that is never a no. */
  viewers: Map<string, Standing>;
  /** Why some or all weren't answered. */
  error?: unknown;
}

/** How many viewers one round may ask about: the three lists take 100 at most. */
export const VIEWERS_PER_ROUND = 100;
/** Followers are asked one by one. */
const FOLLOWERS_AT_ONCE = 5;

const YES = "yes";

/** For the lists: one call, and who isn't in the answer isn't it. */
const fromList = (viewerIds: string[], found: [id: string, standing: string][]): Map<string, Standing> =>
  new Map([...viewerIds.map((id): [string, Standing] => [id, false]), ...found]);

const LISTS: Record<
  Exclude<AskedKind, "follower">,
  (twitch: TwitchApi, viewerIds: string[]) => Promise<Map<string, Standing>>
> = {
  subscriber: async (twitch, ids) =>
    fromList(
      ids,
      (await twitch.subscriptions.getSubscribersAmong(ids)).map((sub) => [sub.user_id, sub.tier]),
    ),
  vip: async (twitch, ids) =>
    fromList(
      ids,
      (await twitch.moderation.getVipsAmong(ids)).map((vip) => [vip.user_id, YES]),
    ),
  moderator: async (twitch, ids) =>
    fromList(
      ids,
      (await twitch.moderation.getModeratorsAmong(ids)).map((moderator) => [moderator.user_id, YES]),
    ),
};

/** Stops at the first question without an answer: the ones after it wouldn't get one either. */
async function askFollowers(twitch: TwitchApi, viewerIds: string[]): Promise<KindAnswer> {
  const answer: KindAnswer = { viewers: new Map() };
  const left = viewerIds.values();
  const worker = async () => {
    for (const id of left) {
      if (answer.error !== undefined) return;
      try {
        answer.viewers.set(id, (await twitch.followers.getFollowInfo(id)) ? YES : false);
      } catch (error) {
        answer.error = error;
      }
    }
  };
  await Promise.all(Array.from({ length: FOLLOWERS_AT_ONCE }, worker));
  return answer;
}

/** Asks Twitch what these viewers are on a channel, VIEWERS_PER_ROUND at most. Each kind on its own: one without an answer leaves the others alone. */
export async function askTwitch(
  broadcasterId: string,
  viewerIds: string[],
  kinds: Iterable<AskedKind>,
): Promise<Map<AskedKind, KindAnswer>> {
  const twitch = new TwitchApi(broadcasterId);
  const ask = async (kind: AskedKind): Promise<KindAnswer> => {
    if (kind === "follower") return askFollowers(twitch, viewerIds);
    try {
      return { viewers: await LISTS[kind](twitch, viewerIds) };
    } catch (error) {
      return { viewers: new Map(), error };
    }
  };
  return new Map(await Promise.all([...kinds].map(async (kind) => [kind, await ask(kind)] as const)));
}

/**
 * Whether a rule is for somebody with this standing. A rule without a tier is
 * for every sub, a rule with one only for that tier. So a tier 3 sub gets the
 * role for every sub and the one for tier 3, but not the one for tier 1.
 */
export function ruleApplies(rule: Pick<DiscordRoleRule, "sub_tier">, standing: Standing): boolean {
  return standing !== false && (rule.sub_tier === null || rule.sub_tier === standing);
}

/** "answered", what the streamer has to do before Twitch answers, or "no_answer" when it only takes another try. */
export type Outcome = "answered" | "no_answer" | TwitchProblem;
type TwitchProblem = Extract<
  RoleProblem,
  "twitch_not_connected" | "twitch_login_expired" | "twitch_permission_missing" | "not_affiliate"
>;

export function outcomeOf(kind: AskedKind, { error }: KindAnswer): Outcome {
  if (error === undefined) return "answered";
  if (isNoTwitchLink(error)) return "twitch_not_connected";
  if (!isHttpClientError(error)) return "no_answer";
  const { status, data } = error.response ?? {};
  if (status === 401) {
    const message = (data as { message?: unknown } | undefined)?.message;
    const isScope = typeof message === "string" && /missing scope/i.test(message);
    return isScope ? "twitch_permission_missing" : "twitch_login_expired";
  }
  // The other lists have no such answer: a 400 there is a mistake of ours.
  return status === 400 && kind === "subscriber" ? "not_affiliate" : "no_answer";
}
