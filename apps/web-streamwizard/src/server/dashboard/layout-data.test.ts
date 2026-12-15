import { describe, expect, it } from "bun:test";
import type { User } from "@supabase/supabase-js";
import { loadDashboardLayoutData } from "./layout-data";

const USER = { id: "u1" } as User;

/**
 * Every dependency records when it starts and waits for the test to let it
 * finish, so a test can see which reads were in flight at the same time.
 */
function setup() {
  const started: string[] = [];
  const gates = new Map<string, () => void>();
  const gated =
    <T>(name: string, value: T) =>
    () => {
      started.push(name);
      return new Promise<T>((resolve) => gates.set(name, () => resolve(value)));
    };
  const release = (...names: string[]) => {
    for (const name of names) gates.get(name)?.();
  };

  const deps = {
    getUser: gated("user", USER),
    getPreferences: gated("prefs", { onboarding_completed: true }),
    hasCloudObsAccess: gated("access", true),
    getFolders: gated("folders", [{ id: "f1" }] as never),
    getFolderClipCounts: gated("counts", { f1: 3 }),
    countClips: gated("clipCount", 7),
  };
  return { deps, started, release };
}

/** Lets pending promise callbacks run. */
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("loadDashboardLayoutData", () => {
  it("runs the reads in two parallel rounds", async () => {
    const { deps, started, release } = setup();
    const result = loadDashboardLayoutData(deps);

    await flush();
    // Round one: everything that needs no user id, alongside the auth check.
    expect(started).toEqual(["user", "prefs", "access"]);

    release("user", "prefs", "access");
    await flush();
    // Round two: the per-user reads, together.
    expect(started.slice(3)).toEqual(["folders", "counts", "clipCount"]);

    release("folders", "counts", "clipCount");
    expect(await result).toEqual({
      user: USER,
      folders: [{ id: "f1" }] as never,
      folderClipCounts: { f1: 3 },
      clipCount: 7,
      onboardingCompleted: true,
      hasCloudObsAccess: true,
    });
  });

  it("falls back to no folder counts when counting fails, and no folders when none load", async () => {
    const result = await loadDashboardLayoutData({
      getUser: async () => USER,
      getPreferences: async () => null,
      hasCloudObsAccess: async () => false,
      getFolders: async () => null,
      getFolderClipCounts: async () => {
        throw new Error("count failed");
      },
      countClips: async () => 0,
    });

    expect(result.folders).toEqual([]);
    expect(result.folderClipCounts).toEqual({});
    // No preferences row means onboarding hasn't been finished.
    expect(result.onboardingCompleted).toBe(false);
  });
});
