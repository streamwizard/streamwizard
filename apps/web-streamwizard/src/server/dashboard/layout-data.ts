import type { User } from "@supabase/supabase-js";
import type { Database } from "@repo/supabase";

type ClipFolder = Database["public"]["Tables"]["clip_folders"]["Row"];

/** What the dashboard layout reads. Passed in, so the loader runs without a DB in tests. */
interface DashboardLayoutDeps {
  getUser: () => Promise<User>;
  getPreferences: () => Promise<{ onboarding_completed: boolean | null } | null>;
  hasCloudObsAccess: () => Promise<boolean>;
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
  hasCloudObsAccess: boolean;
}

/**
 * Everything the dashboard shell needs, in as few round trips as the data
 * allows: the reads that need no user id go out with the auth check, the
 * per-user ones together after it.
 */
export async function loadDashboardLayoutData(deps: DashboardLayoutDeps): Promise<DashboardLayoutData> {
  const [user, prefs, hasCloudObsAccess] = await Promise.all([
    deps.getUser(),
    deps.getPreferences(),
    deps.hasCloudObsAccess(),
  ]);

  const [folders, folderClipCounts, clipCount] = await Promise.all([
    deps.getFolders(user.id),
    deps.getFolderClipCounts(user.id).catch((err: unknown) => {
      console.error("Failed to count clips per folder:", err);
      return {} as Record<string, number>;
    }),
    deps.countClips(user.id),
  ]);

  return {
    user,
    folders: folders ?? [],
    folderClipCounts,
    clipCount,
    onboardingCompleted: !!prefs?.onboarding_completed,
    hasCloudObsAccess,
  };
}
