import { afterAll, beforeEach, expect, mock, spyOn, test } from "bun:test";
import * as sentry from "@repo/sentry";
import * as admin from "@repo/supabase/next/admin";
import * as keyQueries from "@repo/supabase/queries/ingest/ingest";
import * as nodeQueries from "@repo/supabase/queries/ingest/nodes";
import * as passphraseQueries from "@repo/supabase/queries/ingest/srt-passphrase";
import * as sessionQueries from "@repo/supabase/queries/ingest/user-sessions";
import { loadStreamKeysPage } from "./stream-keys-page";

const USER = "0e0e0000-0000-4000-8000-000000000041";
const KEY = { id: "4e440000-0000-4000-8000-000000000041", label: "Phone" };

spyOn(admin, "createAdminClient").mockReturnValue({} as never);
const report = spyOn(sentry, "reportError");
const keys = spyOn(keyQueries, "selectIngestKeys");
const hosts = spyOn(nodeQueries, "getActiveIngestNodeHosts");
const passphrases = spyOn(passphraseQueries, "getSrtPassphrasesForUser");
const recent = spyOn(sessionQueries, "listRecentIngestSessions");
afterAll(() => mock.restore());

beforeEach(() => {
  report.mockReset().mockReturnValue(undefined);
  keys.mockReset().mockResolvedValue({ data: [KEY], error: null } as never);
  hosts.mockReset().mockResolvedValue({ public_hostname: "in.example.test", public_ip: "192.0.2.1", tailscale_ip: null });
  passphrases.mockReset().mockResolvedValue(new Map([[KEY.id, "correct-horse-battery"]]));
  recent.mockReset().mockResolvedValue([]);
});

test("reads only what belongs to the user", async () => {
  const page = await loadStreamKeysPage(USER);
  expect(page).toMatchObject({
    keys: [KEY],
    passphrases: { [KEY.id]: "correct-horse-battery" },
    recentStreams: [],
    ingestHost: "in.example.test",
  });
  for (const query of [keys, passphrases, recent]) expect(query.mock.calls[0]![1]).toBe(USER);
});

test("a server without a domain goes by its IP, and without a server there is no address", async () => {
  hosts.mockResolvedValue({ public_hostname: null, public_ip: "192.0.2.1", tailscale_ip: null });
  expect((await loadStreamKeysPage(USER)).ingestHost).toBe("192.0.2.1");
  hosts.mockResolvedValue(null);
  expect((await loadStreamKeysPage(USER)).ingestHost).toBeNull();
});

test("passphrases and streams that can't be read are missing, not empty, and reported", async () => {
  passphrases.mockRejectedValue(new Error("no key to decrypt with"));
  recent.mockRejectedValue(new Error("statement timeout"));
  expect(await loadStreamKeysPage(USER)).toMatchObject({ keys: [KEY], passphrases: null, recentStreams: null });
  expect(report).toHaveBeenCalledTimes(2);
});

test("keys that can't be read are not shown as none", async () => {
  keys.mockResolvedValue({ data: null, error: new Error("statement timeout") } as never);
  await expect(loadStreamKeysPage(USER)).rejects.toThrow("statement timeout");
});
