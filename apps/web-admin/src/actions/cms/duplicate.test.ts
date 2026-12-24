import { beforeEach, expect, mock, test } from "bun:test";
import { keepAdminLog } from "@/lib/admin-log/test-admin-log";
import { LIMITS, isPlaceholderSlug } from "@/lib/cms/draft";

const ACTOR = "aaaaaaaa-0000-4000-8000-000000000001";
const POST = "bbbbbbbb-0000-4000-8000-000000000002";
const COPY = "cccccccc-0000-4000-8000-000000000003";
const GONE = "That post doesn't exist anymore, or it's in the trash.";

let original: { data: { title: string } | null; error: unknown };
let answer: { data: string | null; error: unknown };
let calls: { name: string; args: Record<string, string> }[] = [];
let reads = 0;
let reports: unknown[] = [];
let isAdmin = true;

const fakeClient = {
  from: () => {
    reads++;
    return { select: () => ({ eq: () => ({ maybeSingle: async () => original }) }) };
  },
  rpc: async (name: string, args: Record<string, string>) => {
    calls.push({ name, args });
    return answer;
  },
};

const realAssertAdmin = await import("@/lib/auth/assert-admin");
mock.module("@/lib/auth/assert-admin", () => ({
  ...realAssertAdmin,
  assertAdmin: async () => {
    if (!isAdmin) throw new Error("Not authorized");
    return ACTOR;
  },
}));
const realAdmin = await import("@repo/supabase/next/admin");
mock.module("@repo/supabase/next/admin", () => ({
  ...realAdmin,
  supabaseAdmin: fakeClient,
  createAdminClient: () => fakeClient,
}));
const realCache = await import("next/cache");
mock.module("next/cache", () => ({ ...realCache, revalidatePath: () => {} }));
const realSentry = await import("@repo/sentry");
mock.module("@repo/sentry", () => ({ ...realSentry, reportError: (error: unknown) => void reports.push(error) }));

await keepAdminLog();
const { duplicateContentAction } = await import("./duplicate");

beforeEach(() => {
  original = { data: { title: "Release 4.2" }, error: null };
  answer = { data: COPY, error: null };
  calls = [];
  reads = 0;
  reports = [];
  isAdmin = true;
});

test("makes a copy with its own title and a placeholder address", async () => {
  expect(await duplicateContentAction({ id: POST })).toEqual({ error: null, id: COPY });
  expect(calls).toHaveLength(1);
  const { name, args } = calls[0]!;
  expect(name).toBe("cms_duplicate");
  expect(args).toMatchObject({ p_content_id: POST, p_actor: ACTOR, p_title: "Release 4.2 (copy)" });
  expect(isPlaceholderSlug(args.p_slug!)).toBe(true);
});

test("a title at the limit stays within it", async () => {
  original.data = { title: "x".repeat(LIMITS.title) };
  await duplicateContentAction({ id: POST });
  expect(calls[0]!.args.p_title!.length).toBe(LIMITS.title);
});

test("a post that is gone or in the trash", async () => {
  original.data = null;
  expect(await duplicateContentAction({ id: POST })).toEqual({ error: GONE, id: null });
  expect(calls).toEqual([]);
  original.data = { title: "Trashed" };
  answer = { data: null, error: { code: "P0001", message: "cms_not_found" } };
  expect(await duplicateContentAction({ id: POST })).toEqual({ error: GONE, id: null });
  expect(reports).toEqual([]);
});

test("a database error is reported, and the admin sees a plain message", async () => {
  answer = { data: null, error: { code: "23503", message: "violates foreign key constraint" } };
  expect(await duplicateContentAction({ id: POST })).toEqual({ error: "Couldn't duplicate it. Try again?", id: null });
  expect(reports).toHaveLength(1);
});

test("bad input and a non-admin never reach the database", async () => {
  for (const input of [{ id: "not-an-id" }, {}, null]) {
    expect((await duplicateContentAction(input as never)).error).toBeTruthy();
  }
  isAdmin = false;
  expect(await duplicateContentAction({ id: POST })).toEqual({ error: "Not authorized", id: null });
  expect([reads, calls.length]).toEqual([0, 0]);
});
