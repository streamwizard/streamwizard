import { afterAll, beforeEach, describe, expect, mock, setSystemTime, spyOn, test } from "bun:test";
import * as sentry from "@repo/sentry";
import * as admin from "@repo/supabase/next/admin";
import * as assetQueries from "@repo/supabase/queries/assets/assets";
import * as folderQueries from "@repo/supabase/queries/assets/folders";
import * as subscriptionQueries from "@repo/supabase/queries/subscriptions/subscriptions";
import * as auth from "@/lib/auth";
import * as storage from "@/lib/media/assets-storage";
import * as tracking from "@/lib/tracking/track";

// The media library keeps an account inside its storage quota from the moment
// an upload is reserved until it is confirmed, and only finished uploads can
// be deleted from it.

const realCache = await import("next/cache");
mock.module("next/cache", () => ({ ...realCache, revalidatePath: () => {} }));

const USER = "0e0e0000-0000-4000-8000-000000000031";
const ASSET = "a55e0000-0000-4000-8000-000000000031";
const KEY = `assets/${USER}/${ASSET}/clip.png`;
const MB = 1024 * 1024;
const NOW = new Date("2027-01-13T12:00:00.000Z");
/** Older than any upload link that still works. */
const EARLIER = "2027-01-13T11:30:00.000Z";
const pending = { id: ASSET, key: KEY, status: "pending", size_bytes: 700, mime_type: "image/png", created_at: EARLIER };
/** Made a minute ago, so the link it came with still works. */
const fresh = { ...pending, created_at: "2027-01-13T11:59:00.000Z" };
/** An hour, the reservation, before the last moment the link can still bring in a file. */
const HELD_UNTIL_LINK_IS_DEAD = "2027-01-13T11:14:00.000Z";

const headObject = mock(async () => ({ size: 700, contentType: "image/png" }) as { size: number; contentType: string } | null);
const deleteObject = mock(async () => {});

const signedIn = spyOn(auth, "tryAuthContext");
const report = spyOn(sentry, "reportError");
const track = spyOn(tracking, "track");
const planQuota = spyOn(subscriptionQueries, "getUserAssetQuotaMb");
const selectAsset = spyOn(assetQueries, "selectUserAsset");
const confirm = spyOn(assetQueries, "confirmUserAsset");
const deleteRow = spyOn(assetQueries, "deleteUserAsset");
const releaseRow = spyOn(assetQueries, "releaseUserAsset");
const readyAssets = spyOn(assetQueries, "selectReadyAssets");
const usage = spyOn(assetQueries, "selectStorageUsage");
const reserve = spyOn(assetQueries, "reserveUserAsset");
const listFolders = spyOn(folderQueries, "listAssetFolders");
const moveToFolder = spyOn(folderQueries, "moveAssetsToFolder");
const renameRow = spyOn(folderQueries, "renameAssetRow");
const { env } = await import("@/lib/env");
spyOn(admin, "createAdminClient").mockReturnValue({} as never);
spyOn(storage, "getAssetsStorage").mockReturnValue({ headObject, deleteObject, presignPut: async () => "https://upload" } as never);
const before = { APP_ENV: env.APP_ENV, NEXT_PUBLIC_ASSET_CDN_URL: env.NEXT_PUBLIC_ASSET_CDN_URL };
afterAll(() => {
  Object.assign(env, before);
  setSystemTime();
  mock.restore();
});

const { confirmAssetUpload, createAssetUpload, deleteAsset, deleteAssets, listAssets, renameAsset } = await import("./assets");

beforeEach(() => {
  setSystemTime(NOW);
  signedIn.mockReset().mockResolvedValue({ user: { id: USER }, supabase: {} } as never);
  report.mockReset().mockReturnValue(undefined);
  track.mockReset().mockResolvedValue(undefined);
  planQuota.mockReset().mockResolvedValue(null);
  selectAsset.mockReset().mockResolvedValue({ data: pending, error: null } as never);
  confirm.mockReset().mockResolvedValue({ data: "ready", error: null } as never);
  deleteRow.mockReset().mockResolvedValue({ error: null } as never);
  releaseRow.mockReset().mockResolvedValue({ error: null } as never);
  readyAssets.mockReset().mockResolvedValue({ data: [], error: null } as never);
  usage.mockReset().mockResolvedValue({ data: { used_bytes: 700 }, error: null } as never);
  listFolders.mockReset().mockResolvedValue([]);
  moveToFolder.mockReset().mockResolvedValue(undefined);
  renameRow.mockReset().mockResolvedValue(true);
  headObject.mockReset().mockResolvedValue({ size: 700, contentType: "image/png" });
  deleteObject.mockReset().mockResolvedValue(undefined);
});

describe("listAssets", () => {
  test("a usage that can't be read is no number, and the files still show", async () => {
    Object.assign(env, { NEXT_PUBLIC_ASSET_CDN_URL: "https://cdn.example.com" });
    const dbError = { message: "connection refused" };
    readyAssets.mockResolvedValue({ data: [{ ...pending, file_name: "clip.png", kind: "image" }], error: null } as never);
    usage.mockResolvedValue({ data: null, error: dbError } as never);
    const { data, error } = await listAssets();
    expect(error).toBeNull();
    expect(data?.used_bytes).toBeNull();
    expect(data?.files.map((file) => file.file_name)).toEqual(["clip.png"]);
    expect(report.mock.calls).toEqual([[dbError, "assets.storage-usage", { userId: USER }]]);
  });

  test("an account that never uploaded uses 0 bytes", async () => {
    usage.mockResolvedValue({ data: null, error: null } as never);
    expect((await listAssets()).data?.used_bytes).toBe(0);
    expect(report).not.toHaveBeenCalled();
  });
});

describe("createAssetUpload", () => {
  test("puts the environment in the file's path, inside the user's own folder", async () => {
    Object.assign(env, { APP_ENV: "staging", NEXT_PUBLIC_ASSET_CDN_URL: "https://cdn.example.com" });
    reserve.mockReset().mockResolvedValue({ data: true, error: null } as never);
    const { data } = await createAssetUpload({ fileName: "clip.png", mimeType: "image/png", sizeBytes: 700 });
    const key = `assets/${USER}/staging/${data?.assetId}/clip.png`;
    expect(reserve.mock.calls[0]?.[1].key).toBe(key);
    expect(data?.url).toBe(`https://cdn.example.com/${key}`);
    expect(moveToFolder).not.toHaveBeenCalled();
  });

  test("puts the file in its folder, and goes on without one when that fails", async () => {
    const folderId = "f01d0000-0000-4000-8000-000000000001";
    reserve.mockReset().mockResolvedValue({ data: true, error: null } as never);
    moveToFolder.mockRejectedValue(new folderQueries.AssetFolderError("not_found"));
    const { data, error } = await createAssetUpload({ fileName: "clip.png", mimeType: "image/png", sizeBytes: 700, folderId });
    expect(error).toBeNull();
    expect(moveToFolder.mock.calls[0]?.[1]).toEqual({ assetIds: [data?.assetId], userId: USER, folderId } as never);
    expect(report).toHaveBeenCalledTimes(1);
  });
});

describe("confirmAssetUpload", () => {
  test("confirms against the quota as it is now and the reservation window", async () => {
    planQuota.mockResolvedValue(250);
    const { data, error } = await confirmAssetUpload(ASSET);
    expect(error).toBeNull();
    expect(data).toMatchObject({ used_bytes: 700, quota_bytes: 250 * MB });
    expect(confirm.mock.calls.map((args) => args[1])).toEqual([
      { id: ASSET, userId: USER, quotaBytes: 250 * MB, reservationCutoff: "2027-01-13T11:00:00.000Z" },
    ]);
    expect(deleteObject).not.toHaveBeenCalled();
    expect(deleteRow).not.toHaveBeenCalled();
    expect(track).toHaveBeenCalledTimes(1);
  });

  test("an account without a plan quota is checked against the free 100MB", async () => {
    await confirmAssetUpload(ASSET);
    expect(confirm.mock.calls[0]![1].quotaBytes).toBe(100 * MB);
  });

  test("an upload that no longer fits is removed and the user is told why", async () => {
    confirm.mockResolvedValue({ data: "no_room", error: null } as never);
    const { data, error } = await confirmAssetUpload(ASSET);
    expect(data).toBeNull();
    expect(error).toBe("Not enough storage left. Delete something to make room.");
    expect(deleteObject.mock.calls).toEqual([[KEY]] as never);
    expect(deleteRow.mock.calls.map((args) => args.slice(1))).toEqual([[ASSET, USER]]);
    expect(track).not.toHaveBeenCalled();
    expect(report).not.toHaveBeenCalled();
  });

  test("a row that is gone by then is not found, and nothing is deleted", async () => {
    confirm.mockResolvedValue({ data: "missing", error: null } as never);
    expect(await confirmAssetUpload(ASSET)).toEqual({ data: null, error: "Upload not found." });
    expect(deleteObject).not.toHaveBeenCalled();
    expect(deleteRow).not.toHaveBeenCalled();
    expect(track).not.toHaveBeenCalled();
  });

  test("a failed confirm is reported and keeps the upload", async () => {
    const dbError = { message: "connection refused" };
    confirm.mockResolvedValue({ data: null, error: dbError } as never);
    expect(await confirmAssetUpload(ASSET)).toEqual({ data: null, error: "Failed to finish the upload." });
    expect(report.mock.calls.map((args) => args[0])).toEqual([dbError]);
    expect(deleteObject).not.toHaveBeenCalled();
    expect(deleteRow).not.toHaveBeenCalled();
  });

  test("an upload that is already ready is not confirmed twice", async () => {
    selectAsset.mockResolvedValue({ data: { ...pending, status: "ready" }, error: null } as never);
    expect((await confirmAssetUpload(ASSET)).error).toBeNull();
    expect(confirm).not.toHaveBeenCalled();
    expect(headObject).not.toHaveBeenCalled();
  });
});

describe("while the upload link still works", () => {
  const released = [{ id: ASSET, userId: USER, createdAt: HELD_UNTIL_LINK_IS_DEAD }];

  test("a deleted file is gone, and its row holds the room until the link is dead", async () => {
    selectAsset.mockResolvedValue({ data: { ...fresh, status: "ready" }, error: null } as never);
    expect((await deleteAsset(ASSET)).error).toBeNull();
    expect(deleteObject.mock.calls).toEqual([[KEY]] as never);
    expect(releaseRow.mock.calls.map((args) => args[1])).toEqual(released);
    expect(deleteRow).not.toHaveBeenCalled();
  });

  test("so does the row of an upload that isn't there yet", async () => {
    selectAsset.mockResolvedValue({ data: fresh, error: null } as never);
    headObject.mockResolvedValue(null);
    expect((await confirmAssetUpload(ASSET)).error).toBe("The upload didn't finish. Try again.");
    expect(releaseRow.mock.calls.map((args) => args[1])).toEqual(released);
    expect(deleteRow).not.toHaveBeenCalled();
  });

  test("a file that was deleted, uploaded again with the same link and deleted again keeps its row too", async () => {
    const back = { ...fresh, created_at: HELD_UNTIL_LINK_IS_DEAD, status: "ready" };
    selectAsset.mockResolvedValue({ data: back, error: null } as never);
    expect((await deleteAsset(ASSET)).error).toBeNull();
    expect(releaseRow.mock.calls.map((args) => args[1])).toEqual(released);
    expect(deleteRow).not.toHaveBeenCalled();

    // A quarter of an hour after the link was made it is dead, and so is the row.
    setSystemTime(new Date("2027-01-13T12:14:00.000Z"));
    expect((await deleteAsset(ASSET)).error).toBeNull();
    expect(deleteRow).toHaveBeenCalledTimes(1);
  });

  test("a failed release keeps the file", async () => {
    selectAsset.mockResolvedValue({ data: { ...fresh, status: "ready" }, error: null } as never);
    releaseRow.mockResolvedValue({ error: { message: "connection refused" } } as never);
    expect((await deleteAsset(ASSET)).error).toBe("Failed to delete the file.");
    expect(deleteObject).not.toHaveBeenCalled();
  });
});

describe("deleteAsset", () => {
  test("deletes a finished upload: the row, then the object", async () => {
    selectAsset.mockResolvedValue({ data: { ...pending, status: "ready" }, error: null } as never);
    expect((await deleteAsset(ASSET)).error).toBeNull();
    expect(deleteRow.mock.calls.map((args) => args.slice(1))).toEqual([[ASSET, USER]]);
    expect(deleteObject.mock.calls).toEqual([[KEY]] as never);
  });

  test("deletes a file with an environment in its path, and refuses one in someone else's folder", async () => {
    const key = `assets/${USER}/production/${ASSET}/clip.png`;
    selectAsset.mockResolvedValue({ data: { ...pending, key, status: "ready" }, error: null } as never);
    expect((await deleteAsset(ASSET)).error).toBeNull();
    expect(deleteObject.mock.calls).toEqual([[key]] as never);

    const foreign = key.replace(USER, "0e0e0000-0000-4000-8000-000000000032");
    selectAsset.mockResolvedValue({ data: { ...pending, key: foreign, status: "ready" }, error: null } as never);
    expect((await deleteAsset(ASSET)).error).toBe("Failed to delete the file.");
    expect(deleteObject).toHaveBeenCalledTimes(1);
  });

  test("an upload that is not finished keeps its row and its reserved room", async () => {
    expect(await deleteAsset(ASSET)).toEqual({ data: null, error: "File not found." });
    expect(deleteRow).not.toHaveBeenCalled();
    expect(deleteObject).not.toHaveBeenCalled();
    expect(track).not.toHaveBeenCalled();
  });

  test("a file of another account is not found", async () => {
    selectAsset.mockResolvedValue({ data: null, error: null } as never);
    expect(await deleteAsset(ASSET)).toEqual({ data: null, error: "File not found." });
    expect(deleteRow).not.toHaveBeenCalled();
  });
});

describe("deleteAssets", () => {
  const OTHER = "a55e0000-0000-4000-8000-000000000032";

  test("deletes every file once", async () => {
    selectAsset.mockImplementation((async (_client: unknown, id: string) => ({
      data: { ...pending, id, key: `assets/${USER}/${id}/clip.png`, status: "ready" },
      error: null,
    })) as never);
    const { data, error } = await deleteAssets({ assetIds: [ASSET, OTHER, ASSET] });
    expect(error).toBeNull();
    expect(data?.files).toEqual([]);
    expect(deleteObject).toHaveBeenCalledTimes(2);
  });

  test("says how many stayed, with the library as it is now", async () => {
    selectAsset.mockResolvedValue({ data: null, error: null } as never);
    const { data, error } = await deleteAssets({ assetIds: [ASSET, OTHER] });
    expect(error).toBe("2 files weren't deleted. Try again?");
    expect(data).not.toBeNull();
  });
});

describe("renameAsset", () => {
  test("keeps the extension of the file and leaves its address alone", async () => {
    selectAsset.mockResolvedValue({ data: { ...pending, status: "ready" }, error: null } as never);
    expect((await renameAsset({ assetId: ASSET, name: " My logo.gif " })).error).toBeNull();
    expect(renameRow.mock.calls[0]?.[1]).toEqual({ id: ASSET, userId: USER, fileName: "My logo.gif.png" });
  });

  test("a file of another account is not found", async () => {
    selectAsset.mockResolvedValue({ data: null, error: null } as never);
    expect((await renameAsset({ assetId: ASSET, name: "Logo" })).error).toBe("File not found.");
    expect(renameRow).not.toHaveBeenCalled();
  });
});
