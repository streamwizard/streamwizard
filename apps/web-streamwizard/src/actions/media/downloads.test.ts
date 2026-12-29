import { afterAll, beforeEach, expect, mock, spyOn, test } from "bun:test";
import * as sentry from "@repo/sentry";
import * as assetQueries from "@repo/supabase/queries/assets/assets";
import * as auth from "@/lib/auth";
import * as storage from "@/lib/media/assets-storage";
import * as tracking from "@/lib/tracking/track";

// A download link opens a file without asking who follows it, so it is only
// made for a file that is in the signed-in account's own library.

const USER = "0e0e0000-0000-4000-8000-000000000051";
const id = (n: number) => `a55e0000-0000-4000-8000-00000000005${n}`;
const file = (n: number, user = USER) => ({ id: id(n), key: `assets/${user}/${id(n)}/upload.png`, file_name: `Raid ${n}.png` });

const signedIn = spyOn(auth, "tryAuthContext");
const library = spyOn(assetQueries, "selectReadyAssets");
const report = spyOn(sentry, "reportError");
spyOn(tracking, "track").mockResolvedValue(undefined);
const presign = mock(async (key: string, name: string) => `https://files/${key}?name=${name}`);
spyOn(storage, "getAssetsStorage").mockReturnValue({ presignDownload: presign } as never);
afterAll(() => mock.restore());

const { getMediaDownloads } = await import("./downloads");

beforeEach(() => {
  signedIn.mockReset().mockResolvedValue({ user: { id: USER }, supabase: {} } as never);
  library.mockReset().mockResolvedValue({ data: [file(1), file(2)], error: null } as never);
  report.mockReset().mockReturnValue(undefined);
  presign.mockClear();
});

test("nobody signed in gets no link", async () => {
  signedIn.mockResolvedValue(null);
  expect(await getMediaDownloads({ assetIds: [id(1)] })).toEqual({ data: null, error: "Unauthorized" });
  expect(library).not.toHaveBeenCalled();
});

test("only the asked files, under the names they have in the library", async () => {
  expect((await getMediaDownloads({ assetIds: [id(2)] })).error).toBeNull();
  expect(presign.mock.calls).toEqual([[file(2).key, "Raid 2.png"]]);
});

test("no link for a file that isn't in the library, or whose key is someone else's", async () => {
  library.mockResolvedValue({ data: [file(1, "0e0e0000-0000-4000-8000-000000000099")], error: null } as never);
  expect(await getMediaDownloads({ assetIds: [id(1), id(3)] })).toEqual({ data: null, error: "File not found." });
  expect(presign).not.toHaveBeenCalled();
});

test("a failure keeps the details to itself", async () => {
  library.mockResolvedValue({ data: null, error: new Error("secret_table") } as never);
  expect(await getMediaDownloads({ assetIds: [id(1)] })).toEqual({ data: null, error: "Couldn't start the download. Try again?" });
  expect(report).toHaveBeenCalled();
});
