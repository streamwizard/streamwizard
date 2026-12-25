import { afterAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import * as sentry from "@repo/sentry";
import * as discordApi from "@repo/discord-api";
import * as admin from "@repo/supabase/next/admin";
import * as discordQueries from "@repo/supabase/queries/discord/discord";
import * as keyQueries from "@repo/supabase/queries/ingest/ingest";
import * as nodeQueries from "@repo/supabase/queries/ingest/nodes";
import * as passphraseQueries from "@repo/supabase/queries/ingest/srt-passphrase";
import * as sessionQueries from "@repo/supabase/queries/ingest/user-sessions";
import * as auth from "@/lib/auth";
import * as ingestAccess from "@/lib/obs/ingest-access";
import { PLAN_CHECK_FAILED } from "@/lib/plan-refusal";
import * as tracking from "@/lib/tracking/track";

// Creating an ingest key writes two rows: the key and the output key OBS pulls
// with. The user gets a key only when both are there, and never a second one.

const realCache = await import("next/cache");
mock.module("next/cache", () => ({ ...realCache, revalidatePath: () => {} }));

const USER = "0e0e0000-0000-4000-8000-000000000021";
const KEY = { id: "4e440000-0000-4000-8000-000000000021", user_id: USER, label: "Camera 1" };
const dbError = { message: "connection refused" };

const signedIn = spyOn(auth, "tryAuthContext");
const hasPlan = spyOn(ingestAccess, "canCreateIngestKeys");
const track = spyOn(tracking, "track");
const report = spyOn(sentry, "reportError");
const existingKeys = spyOn(keyQueries, "selectIngestKeyIds");
const insertKey = spyOn(keyQueries, "insertIngestKey");
const insertOutput = spyOn(keyQueries, "insertOutputKey");
const deleteKey = spyOn(keyQueries, "deleteIngestKey");
const rotateKey = spyOn(keyQueries, "rotateIngestKeySecret");
const keyRows = spyOn(keyQueries, "selectIngestKeys");
const isStreaming = spyOn(sessionQueries, "ingestKeyHasOpenSession");
const savePassphrase = spyOn(passphraseQueries, "setIngestKeySrtPassphrase");
const discordUser = spyOn(discordQueries, "getDiscordUserIdForUser");
const sendDm = spyOn(discordApi, "sendDiscordDirectMessage");
spyOn(admin, "createAdminClient").mockReturnValue({} as never);
spyOn(nodeQueries, "getActiveIngestNodeHosts").mockResolvedValue(null);
afterAll(() => mock.restore());

const { createIngestKey, deleteIngestKey, rotateIngestKey, setSrtPassphrase } = await import("./ingest-keys");

beforeEach(() => {
  signedIn.mockReset().mockResolvedValue({ user: { id: USER }, supabase: {} } as never);
  hasPlan.mockReset().mockResolvedValue(true);
  track.mockReset().mockResolvedValue(undefined);
  report.mockReset().mockReturnValue(undefined);
  existingKeys.mockReset().mockResolvedValue({ data: [], error: null } as never);
  insertKey.mockReset().mockResolvedValue({ data: KEY, error: null } as never);
  insertOutput.mockReset().mockResolvedValue({ data: {}, error: null } as never);
  deleteKey.mockReset().mockResolvedValue({ error: null } as never);
  rotateKey.mockReset();
  keyRows.mockReset().mockResolvedValue({ data: [{ ...KEY, stream_key_prefix: "a3f9c2e1" }], error: null } as never);
  isStreaming.mockReset().mockResolvedValue(false);
  savePassphrase.mockReset().mockResolvedValue(true);
  discordUser.mockReset().mockResolvedValue(null);
  sendDm.mockReset();
});

describe("createIngestKey", () => {
  test("stores the key with its output key and shows it once", async () => {
    const { data, error } = await createIngestKey("Camera 1");
    expect(error).toBeNull();
    expect(data).toMatchObject(KEY);
    // The key shown is the key stored, and OBS gets a different one.
    expect(insertKey.mock.calls[0]![1]).toEqual({ user_id: USER, label: "Camera 1", streamKey: data!.stream_key });
    expect(insertOutput.mock.calls[0]![1]).toMatchObject({ user_id: USER, key_id: KEY.id });
    expect(insertOutput.mock.calls[0]![1].outputKey).not.toBe(data!.stream_key);
  });

  test("a failed output key takes the ingest key back and returns an error", async () => {
    insertOutput.mockResolvedValue({ data: null, error: dbError } as never);
    const { data, error } = await createIngestKey("Camera 1");
    expect(data).toBeNull();
    expect(error).toBe("Couldn't create your stream key. Try again?");
    expect(deleteKey.mock.calls.map((args) => args.slice(1))).toEqual([[KEY.id, USER]]);
    expect(report.mock.calls.map((args) => args[0])).toEqual([dbError]);
    // No key to use, so nothing to send, and only the error to count.
    expect(discordUser).not.toHaveBeenCalled();
    expect(track.mock.calls).toEqual([["action_failed", { area: "irl", error_code: "unknown" }]]);
  });

  test("reports an ingest key it could not take back", async () => {
    const deleteError = { message: "delete refused" };
    insertOutput.mockResolvedValue({ data: null, error: dbError } as never);
    deleteKey.mockResolvedValue({ error: deleteError } as never);
    expect((await createIngestKey("Camera 1")).data).toBeNull();
    expect(report.mock.calls.map((args) => args[0])).toEqual([deleteError, dbError]);
  });

  test("a failed check for an existing key creates nothing", async () => {
    existingKeys.mockResolvedValue({ data: null, error: dbError } as never);
    const { data, error } = await createIngestKey("Camera 1");
    expect(data).toBeNull();
    expect(error).toBe("Couldn't create your stream key. Try again?");
    expect(insertKey).not.toHaveBeenCalled();
  });

  test("refuses a second key, a missing plan and a signed-out caller", async () => {
    existingKeys.mockResolvedValue({ data: [{ id: KEY.id }], error: null } as never);
    expect((await createIngestKey("Camera 1")).error).toBe("You've already got a stream key. Rotate it instead.");
    hasPlan.mockResolvedValue(false);
    expect((await createIngestKey("Camera 1")).error).toBe(ingestAccess.INGEST_PLAN_REQUIRED);
    signedIn.mockResolvedValue(null);
    expect((await createIngestKey("Camera 1")).error).toBe("Unauthorized");
    expect(insertKey).not.toHaveBeenCalled();
  });

  test("creates and replaces nothing when the plan can't be read, and says that", async () => {
    hasPlan.mockRejectedValue(new Error("statement timeout"));
    expect(await createIngestKey("Camera 1")).toEqual({ data: null, error: PLAN_CHECK_FAILED });
    expect(await rotateIngestKey(KEY.id)).toEqual({ data: null, error: PLAN_CHECK_FAILED });
    expect(insertKey).not.toHaveBeenCalled();
    expect(rotateKey).not.toHaveBeenCalled();
    expect(report).toHaveBeenCalledTimes(2);
  });

  test("a Discord message that can't be sent doesn't lose the key", async () => {
    discordUser.mockResolvedValue("discord-1");
    sendDm.mockRejectedValue(new Error("DMs are off"));
    const { data, error } = await createIngestKey("Camera 1");
    expect(error).toBeNull();
    expect(data?.stream_key).toBeString();
    expect(report).toHaveBeenCalledTimes(1);
  });

  test("the Discord message gives no address while no server is set up", async () => {
    discordUser.mockResolvedValue("discord-1");
    const { data } = await createIngestKey("Camera 1");
    const message = JSON.stringify(sendDm.mock.calls[0]![1]);
    expect(message).toContain(data!.stream_key);
    expect(message).toContain("Not set up yet");
    expect(message).not.toContain("srt://");
  });
});

describe("rotateIngestKey", () => {
  test("only looks for the key among the caller's own", async () => {
    rotateKey.mockResolvedValue({ data: null, error: { message: "no rows" } } as never);
    expect((await rotateIngestKey(KEY.id)).data).toBeNull();
    expect(rotateKey.mock.calls[0]!.slice(1, 3)).toEqual([KEY.id, USER]);
  });

  test("needs a plan", async () => {
    hasPlan.mockResolvedValue(false);
    expect((await rotateIngestKey(KEY.id)).error).toBe(ingestAccess.INGEST_PLAN_REQUIRED);
    expect(rotateKey).not.toHaveBeenCalled();
  });
});

describe("deleteIngestKey", () => {
  test("deletes a key that no stream is using", async () => {
    expect(await deleteIngestKey(KEY.id)).toEqual({ error: null });
    expect(isStreaming.mock.calls[0]!.slice(1)).toEqual([KEY.id, USER]);
    expect(deleteKey.mock.calls[0]!.slice(1)).toEqual([KEY.id, USER]);
  });

  test("keeps a key that is streaming right now", async () => {
    isStreaming.mockResolvedValue(true);
    expect((await deleteIngestKey(KEY.id)).error).toContain("streaming right now");
    expect(deleteKey).not.toHaveBeenCalled();
  });

  test("keeps the key when nobody can say whether it is streaming", async () => {
    isStreaming.mockRejectedValue(new Error("statement timeout"));
    expect((await deleteIngestKey(KEY.id)).error).toBe("Couldn't delete your stream key. Try again?");
    expect(deleteKey).not.toHaveBeenCalled();
    expect(report).toHaveBeenCalledTimes(1);
  });
});

describe("setSrtPassphrase", () => {
  const OWN = "Strong-pass-1234";

  test("saves a passphrase on the caller's own key, and null turns it off", async () => {
    expect(await setSrtPassphrase(KEY.id, OWN)).toEqual({ error: null });
    expect(await setSrtPassphrase(KEY.id, null)).toEqual({ error: null });
    expect(savePassphrase.mock.calls.map((args) => args.slice(1))).toEqual([
      [KEY.id, USER, OWN],
      [KEY.id, USER, null],
    ]);
  });

  test("only takes one that passes the rules", async () => {
    expect((await setSrtPassphrase(KEY.id, "Short-pass-123!")).error).toContain("16 to 79");
    expect((await setSrtPassphrase(KEY.id, "has space A1!abcdef")).error).toContain("No spaces");
    expect((await setSrtPassphrase(KEY.id, "a3f9c2e17b4d5a6c8e9f0a1b")).error).toContain("stream key");
    expect((await setSrtPassphrase(KEY.id, { passphrase: OWN } as never)).error).toBe("That passphrase can't be used.");
    expect(savePassphrase).not.toHaveBeenCalled();
  });

  test("another user's key or a value that isn't an id saves nothing", async () => {
    keyRows.mockResolvedValue({ data: [], error: null } as never);
    expect((await setSrtPassphrase(KEY.id, OWN)).error).toBe("Key not found");
    expect((await setSrtPassphrase("not-an-id", OWN)).error).toBe("Key not found");
    expect(savePassphrase).not.toHaveBeenCalled();
  });

  test("needs a plan", async () => {
    hasPlan.mockResolvedValue(false);
    expect((await setSrtPassphrase(KEY.id, OWN)).error).toBe(ingestAccess.INGEST_PLAN_REQUIRED);
    expect(savePassphrase).not.toHaveBeenCalled();
  });

  test("a failed save answers in our own words, and no report or count holds the passphrase", async () => {
    savePassphrase.mockRejectedValue(new Error("23514"));
    expect((await setSrtPassphrase(KEY.id, OWN)).error).toBe("Couldn't save the passphrase. Try again?");
    expect(report).toHaveBeenCalledTimes(1);
    expect(JSON.stringify([report.mock.calls, track.mock.calls])).not.toContain(OWN);
  });
});
