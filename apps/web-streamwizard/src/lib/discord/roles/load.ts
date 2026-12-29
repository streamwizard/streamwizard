import "server-only";

import { supabaseAdmin } from "@repo/supabase/next/admin";
import type { LimitUsage } from "@repo/supabase/queries/discord/servers/limits";
import { type DiscordServerProblem, listProblems } from "@repo/supabase/queries/discord/servers/problems";
import { type DiscordRoleRule, listRoleRules } from "@repo/supabase/queries/discord/servers/role-rules";
import { countServerViewers } from "@repo/supabase/queries/discord/servers/viewers";
import { getUserIdentity } from "@repo/supabase/queries/users/identity";
import { getTwitchLinkByUserId } from "@repo/supabase/queries/users/user";
import type { AuthContext } from "@/lib/auth";
import { problemTexts } from "@/lib/discord/problems";
import { env } from "@/lib/env";
import type { ActiveServer } from "@/server/discord/servers/page";
import { VIEWER_PAGES } from "@/server/discord/viewer-link/paths";
import { type ChannelRewards, loadChannelRewards } from "./rewards";
import { bySlot, mayRead, ruleOfSlot, TWITCH_ROLE_SLOTS, type TwitchRoleSlot } from "./twitch-roles";

/** Where a viewer connects their accounts, as the bot's message has it too. The same for every server. */
export const viewerLinkUrl = (): string => new URL(VIEWER_PAGES.link, env.NEXT_PUBLIC_BASE_URL).href;

export interface RewardRole {
  ruleId: string;
  rewardId: string;
  /** As it was when the rule was made. */
  rewardTitle: string;
  roleId: string;
  /** Null: the role stays. */
  days: number | null;
  problems: string[];
}

export interface RolesPage {
  /** Viewers who connected their accounts and are in this server. */
  connected: number;
  twitchRoles: Record<TwitchRoleSlot, { roleId: string | null; problems: string[] }>;
  /** The rows Twitch needs a yes for before we can know who that is. */
  needsTwitch: TwitchRoleSlot[];
  rewardRoles: RewardRole[];
  rewardUsage: LimitUsage;
  /** What is wrong with all roles together. The rest stands next to its role. */
  problems: string[];
  /** Asked from Twitch while the page is there already. Never rejects. */
  rewards: Promise<ChannelRewards>;
}

export interface LiveRolePage {
  problems: string[];
  /** The Discord account on their StreamWizard account, which gets the live role. Null: they connected none, so the account that added the bot gets it. */
  streamer: { name: string | null } | null;
}

/** Said by the page itself, at the moment it is true, so the report of the last check would only repeat it. */
const SHOWN_BY_PAGE = new Set(["role_gone", "twitch_permission_missing", "no_role_chosen"]);

const ANOTHER_ROLE = "A role the bot gave, which isn't on this page:";

/** A problem is about a rule, or about its role when the bot can't take that off somebody. */
const isAbout = ({ subject_id }: DiscordServerProblem, rule: DiscordRoleRule): boolean => subject_id === rule.id || subject_id === rule.role_id;

/** Everything the page about Twitch roles shows, apart from Discord's own list of channels and roles. */
export async function loadRolesPage({ server, limits }: ActiveServer, { supabase, user, broadcasterId }: AuthContext): Promise<RolesPage> {
  const guildId = server.guild_id;
  const [rules, reported, connected, twitch] = await Promise.all([
    listRoleRules(supabaseAdmin, guildId),
    listProblems(supabaseAdmin, guildId),
    countServerViewers(supabaseAdmin, guildId),
    getTwitchLinkByUserId(supabase, user.id),
  ]);
  const scopes = twitch?.twitch_scopes ?? null;
  const problems = reported.filter(({ code }) => !SHOWN_BY_PAGE.has(code));
  const textsOf = (rule: DiscordRoleRule | undefined) =>
    rule ? problemTexts(problems.filter((problem) => isAbout(problem, rule)), "twitch_roles") : [];
  // Not about a rule of this page: about all of it, or about a role that no rule gives any more.
  const others = problems.filter((problem) => !rules.some((rule) => isAbout(problem, rule)));

  const twitchRoles = bySlot((slot) => {
    const rule = ruleOfSlot(rules, slot);
    return { roleId: rule?.role_id ?? null, problems: textsOf(rule) };
  });
  const rewardRoles = rules.flatMap((rule): RewardRole[] =>
    rule.reward_id
      ? [
          {
            ruleId: rule.id,
            rewardId: rule.reward_id,
            rewardTitle: rule.reward_title ?? "Channel point reward",
            roleId: rule.role_id,
            days: rule.grant_days,
            problems: textsOf(rule),
          },
        ]
      : [],
  );

  return {
    connected,
    twitchRoles,
    needsTwitch: TWITCH_ROLE_SLOTS.filter((slot) => !mayRead(slot, scopes)),
    rewardRoles,
    rewardUsage: { used: rewardRoles.length, allowed: limits.max_reward_roles },
    problems: [
      ...problemTexts(others.filter(({ subject_id }) => subject_id === ""), "twitch_roles"),
      ...problemTexts(others.filter(({ subject_id }) => subject_id !== ""), "twitch_roles").map((text) => `${ANOTHER_ROLE} ${text}`),
    ],
    rewards: loadChannelRewards(broadcasterId, scopes),
  };
}

export async function loadLiveRolePage({ server }: ActiveServer): Promise<LiveRolePage> {
  const [reported, identity] = await Promise.all([
    listProblems(supabaseAdmin, server.guild_id),
    getUserIdentity(supabaseAdmin, { userId: server.user_id }),
  ]);
  return {
    problems: problemTexts(reported.filter(({ code }) => !SHOWN_BY_PAGE.has(code)), "live_role"),
    streamer: identity?.discord ? { name: identity.discord.username } : null,
  };
}
