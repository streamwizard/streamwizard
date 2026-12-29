import { afterAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import * as sentry from "@repo/sentry";
import * as admin from "@repo/supabase/next/admin";
import * as assetQueries from "@repo/supabase/queries/assets/assets";
import * as folderQueries from "@repo/supabase/queries/assets/folders";
import * as subscriptionQueries from "@repo/supabase/queries/subscriptions/subscriptions";
import * as auth from "@/lib/auth";
import * as tracking from "@/lib/tracking/track";

// Folders belong to the signed-in account. What needs the service role gets
// that account's id with it, and a refusal by the database becomes a sentence.

const realCache = await import("next/cache");
mock.module("next/cache", () => ({ ...realCache, revalidatePath: () => {} }));

const USER = "0e0e0000-0000-4000-8000-000000000031";
const FOLDER = "f01d0000-0000-4000-8000-000000000001";
const OTHER = "f01d0000-0000-4000-8000-000000000002";
const ASSET = "a55e0000-0000-4000-8000-000000000031";
const SESSION = { session: true } as never;
const SERVICE = { service: true } as never;

const signedIn = spyOn(auth, "tryAuthContext");
const report = spyOn(sentry, "reportError");
const list = spyOn(folderQueries, "listAssetFolders");
const create = spyOn(folderQueries, "createAssetFolder");
const update = spyOn(folderQueries, "updateAssetFolder");
const remove = spyOn(folderQueries, "deleteAssetFolder");
const moveFiles = spyOn(folderQueries, "moveAssetsToFolder");
spyOn(admin, "createAdminClient").mockReturnValue(SERVICE);
spyOn(tracking, "track").mockResolvedValue(undefined);
spyOn(subscriptionQueries, "getUserAssetQuotaMb").mockResolvedValue(null);
spyOn(assetQueries, "selectReadyAssets").mockResolvedValue({ data: [], error: null } as never);
spyOn(assetQueries, "selectStorageUsage").mockResolvedValue({ data: null, error: null } as never);
afterAll(() => mock.restore());

const { createMediaFolder, deleteMediaFolder, ensureMediaFolders, moveMedia, renameMediaFolder } = await import("./folders");
const { AssetFolderError } = folderQueries;

beforeEach(() => {
  signedIn.mockReset().mockResolvedValue({ user: { id: USER }, supabase: SESSION } as never);
  report.mockReset().mockReturnValue(undefined);
  list.mockReset().mockResolvedValue([]);
  create.mockReset().mockImplementation(async (_client, input) => ({
    id: `made:${input.name}`,
    name: input.name,
    parent_folder_id: input.parentFolderId,
  }));
  update.mockReset().mockResolvedValue(true);
  remove.mockReset().mockResolvedValue(true);
  moveFiles.mockReset().mockResolvedValue(undefined);
});

test("nobody signed in changes nothing", async () => {
  signedIn.mockResolvedValue(null);
  const answers = await Promise.all([
    createMediaFolder({ name: "Alerts", parentId: null }),
    renameMediaFolder({ folderId: FOLDER, name: "Alerts" }),
    deleteMediaFolder({ folderId: FOLDER }),
    moveMedia({ assetIds: [ASSET], folderIds: [], targetId: null }),
    ensureMediaFolders({ parentId: null, paths: [["Alerts"]] }),
  ]);
  expect(answers.map((answer) => answer.error)).toEqual(Array(5).fill("Unauthorized"));
  for (const query of [create, update, remove, moveFiles, list]) expect(query).not.toHaveBeenCalled();
});

describe("a folder's name", () => {
  test("is trimmed, and saved with the user's own rights", async () => {
    expect((await createMediaFolder({ name: "  Alerts 🎉 ", parentId: FOLDER })).error).toBeNull();
    expect(create.mock.calls).toEqual([[SESSION, { userId: USER, name: "Alerts 🎉", parentFolderId: FOLDER }]]);
  });

  test("can't be empty, too long or have characters nobody sees", async () => {
    expect((await createMediaFolder({ name: "  ", parentId: null })).error).toBe("Give it a name first.");
    expect((await createMediaFolder({ name: "a".repeat(65), parentId: null })).error).toBe("Keep the name under 65 characters.");
    expect((await renameMediaFolder({ folderId: FOLDER, name: "gnp\u202Egol" })).error).toContain("nobody can see");
    expect(create).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  test("that is taken gets a sentence, and no error report", async () => {
    create.mockRejectedValue(new AssetFolderError("name_taken"));
    update.mockRejectedValue(new AssetFolderError("name_taken"));
    const taken = "There's already a folder with that name here.";
    expect((await createMediaFolder({ name: "Alerts", parentId: null })).error).toBe(taken);
    expect((await renameMediaFolder({ folderId: FOLDER, name: "Alerts" })).error).toBe(taken);
    expect(report).not.toHaveBeenCalled();
  });
});

test("a folder that is gone can't be renamed", async () => {
  update.mockResolvedValue(false);
  expect((await renameMediaFolder({ folderId: FOLDER, name: "Alerts" })).error).toContain("That folder is gone");
});

test("deleting a folder names the account it has to belong to", async () => {
  expect((await deleteMediaFolder({ folderId: FOLDER })).error).toBeNull();
  expect(remove.mock.calls).toEqual([[SERVICE, { id: FOLDER, userId: USER }]]);
});

describe("moveMedia", () => {
  test("moves files with the service role and folders with the user's rights", async () => {
    expect((await moveMedia({ assetIds: [ASSET], folderIds: [OTHER], targetId: FOLDER })).error).toBeNull();
    expect(moveFiles.mock.calls).toEqual([[SERVICE, { assetIds: [ASSET], userId: USER, folderId: FOLDER }]]);
    expect(update.mock.calls).toEqual([[SESSION, { id: OTHER, userId: USER, change: { parent_folder_id: FOLDER } }]]);
  });

  test("a refused move says why, with the library as it is now", async () => {
    update.mockRejectedValue(new AssetFolderError("not_allowed"));
    const { data, error } = await moveMedia({ assetIds: [], folderIds: [FOLDER], targetId: OTHER });
    expect(error).toBe("That folder can't go there.");
    expect(data?.folders).toEqual([]);
  });

  test("something unexpected is reported, and not shown", async () => {
    moveFiles.mockRejectedValue({ code: "57014", message: "canceling statement" });
    expect((await moveMedia({ assetIds: [ASSET], folderIds: [], targetId: FOLDER })).error).toBe("Couldn't move that. Try again?");
    expect(report).toHaveBeenCalledTimes(1);
  });

  test("nothing to move is refused", async () => {
    expect((await moveMedia({ assetIds: [], folderIds: [], targetId: null })).data).toBeNull();
  });
});

describe("ensureMediaFolders", () => {
  test("makes what is missing once, and uses what is there", async () => {
    list.mockResolvedValue([{ id: "alerts", name: "alerts", parent_folder_id: null }]);
    const { data } = await ensureMediaFolders({ parentId: null, paths: [["Alerts", "Raids"], ["Alerts"], ["Alerts", "Raids", "Big"]] });
    expect(data?.folderIds).toEqual(["made:Raids", "alerts", "made:Big"]);
    expect(create.mock.calls.map((call) => call[1])).toEqual([
      { userId: USER, name: "Raids", parentFolderId: "alerts" },
      { userId: USER, name: "Big", parentFolderId: "made:Raids" },
    ]);
  });

  test("stops when the library is full of folders", async () => {
    create.mockRejectedValue(new AssetFolderError("not_allowed"));
    expect((await ensureMediaFolders({ parentId: null, paths: [["Alerts"]] })).error).toBe("Your library has no room for that many folders.");
  });
});
