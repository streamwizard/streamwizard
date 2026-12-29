import type { User } from "@supabase/supabase-js";
import type { Database } from "@repo/supabase";
import type { ListedDiscordServer } from "@repo/supabase/queries/discord/servers/servers";
import type { SidebarServer } from "@/lib/discord/pages";
import { orNull } from "@/lib/or-null";
import { getDiscordStatus, type DiscordStatus, type DiscordStatusDeps } from "@/server/discord/discord-status";

type ClipFolder = Database["public"]["Tables"]["clip_folders"]["Row"];

/** What the dashboard layout reads. Passed in, so the loader runs without a DB in tests. */
interface DashboardLayoutDeps extends DiscordStatusDeps {
  getUser: () => Promise<User>;
  getPreferences: () => Promise<{ onboarding_completed: boolean | null; show_stream_stats?: boolean | null } | null>;
  hasCloudObsAccess: () => Promise<boolean>;
  hasDiscordBotAccess: () => Promise<boolean>;
  /** Their Discord servers, also those the bot has left. */
  listDiscordServers: (userId: string) => Promise<ListedDiscordServer[]>;
  getFolders: (userId: string) => Promise<ClipFolder[] | null>;
  getFolderClipCounts: (userId: string) => Promise<Record<string, number>>;
  countClips: (userId: string) => Promise<number>;
}

export interface DashboardLayoutData {
  user: User;
  folders: ClipFolder[];
  folderClipCounts: Record<string, number>;
  clipCount: number;
  onboardingCompleted: boolean;
  discordStatus: DiscordStatus;
  hasCloudObsAccess: boolean;
  /** Off hides the analytics page: its link here, and the page itself sends them to their clips. */
  showsStreamStats: boolean;
  /** Invited, or no longer invited with the bot still in a server of theirs: only there can they remove it. */
  showsDiscordBot: boolean;
  /** Their Discord servers, also those that stopped: the sidebar names the one on the screen. */
  discordServers: SidebarServer[];
}

/**
 * Everything the dashboard shell needs, in as few round trips as the data
 * allows: the reads that need no user id go out with the auth check, the
 * per-user ones together after it. Only the Discord check waits on the
 * preferences, and only while onboarding is still in progress.
 */
export async function loadDashboardLayoutData(deps: DashboardLayoutDeps): Promise<DashboardLayoutData> {
  const [user, prefs, cloudObsAccess, discordBotAccess] = await Promise.all([
    deps.getUser(),
    deps.getPreferences(),
    // Only for the IRL links in the sidebar, which every page has. The pages behind them check for themselves.
    orNull(deps.hasCloudObsAccess(), "dashboard-layout.cloud-obs-access"),
    orNull(deps.hasDiscordBotAccess(), "dashboard-layout.discord-bot-access"),
  ]);

  const [folders, folderClipCounts, clipCount, discordServers] = await Promise.all([
    deps.getFolders(user.id),
    deps.getFolderClipCounts(user.id).catch((err: unknown) => {
      console.error("Failed to count clips per folder:", err);
      return {} as Record<string, number>;
    }),
    deps.countClips(user.id),
    orNull(deps.listDiscordServers(user.id), "dashboard-layout.discord-servers"),
  ]);

  const onboardingCompleted = !!prefs?.onboarding_completed;
  // Only checked while onboarding is still in progress — avoids an extra
  // Discord REST call on every dashboard page load for everyone past it.
  const discordStatus = onboardingCompleted ? "not_linked" : await getDiscordStatus(deps, user.id);

  return {
    user,
    folders: folders ?? [],
    folderClipCounts,
    clipCount,
    onboardingCompleted,
    discordStatus,
    hasCloudObsAccess: cloudObsAccess ?? false,
    showsStreamStats: prefs?.show_stream_stats ?? true,
    showsDiscordBot: discordBotAccess || !!discordServers?.some(({ state }) => state !== "removed"),
    discordServers: (discordServers ?? []).map(({ state, server }) => ({
      guildId: server.guild_id,
      name: server.name,
      iconHash: server.icon_hash,
      isActive: state === "active",
    })),
  };
}
