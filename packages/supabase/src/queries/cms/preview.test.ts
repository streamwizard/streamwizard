import { beforeEach, describe, expect, it } from "bun:test";
import { createClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";
import {
  deleteEndedCmsPreviewTokens,
  extendCmsEditorPreviewToken,
  listActiveCmsPreviewTokens,
  markCmsPreviewOpened,
  revokeSharedCmsPreviewTokens,
} from "./preview";

// These run with the service role, so what they leave alone is decided by
// their filters and nothing else.

const LINK = "11111111-0000-4000-8000-000000000001";
const POST = "22222222-0000-4000-8000-000000000002";
const ADMIN = "33333333-0000-4000-8000-000000000003";

let sent: { method: string; filters: Record<string, string>; body: unknown }[] = [];
const client = createClient<Database>("http://localhost", "test", {
  global: {
    fetch: (async (url: string, init: RequestInit) => {
      const { select: _columns, order: _order, ...filters } = Object.fromEntries(new URL(url).searchParams);
      sent.push({ method: init.method ?? "GET", filters, body: init.body ? JSON.parse(String(init.body)) : null });
      return new Response("[]", { headers: { "content-type": "application/json", "content-range": "*/3" } });
    }) as unknown as typeof fetch,
  },
  auth: { persistSession: false },
});

beforeEach(() => {
  sent = [];
});

describe("CMS preview links", () => {
  it("extends only a working editor link, for the admin it was made for", async () => {
    const expiresAt = "2026-12-22T13:00:00.000Z";
    const { data } = await extendCmsEditorPreviewToken(client, { id: LINK, contentId: POST, createdBy: ADMIN, expiresAt });
    expect(data).toBeNull();
    expect(sent[0]).toEqual({
      method: "PATCH",
      filters: {
        id: `eq.${LINK}`,
        content_id: `eq.${POST}`,
        created_by: `eq.${ADMIN}`,
        purpose: "eq.editor",
        revoked_at: "is.null",
        expires_at: expect.stringMatching(/^gt\.\d{4}-/),
      },
      body: { expires_at: expiresAt },
    });
  });

  it("lists only shared links that still work", async () => {
    await listActiveCmsPreviewTokens(client, POST);
    expect(sent[0]?.filters).toEqual({
      content_id: `eq.${POST}`,
      purpose: "eq.share",
      revoked_at: "is.null",
      expires_at: expect.stringMatching(/^gt\./),
    });
  });

  it("turns off all shared links of one post and no editor links", async () => {
    await revokeSharedCmsPreviewTokens(client, POST);
    expect(sent[0]?.filters).toEqual({ content_id: `eq.${POST}`, purpose: "eq.share", revoked_at: "is.null" });
  });

  it("notes an open on a shared link once per window", async () => {
    await markCmsPreviewOpened(client, LINK, new Date("2026-12-22T12:00:00Z"), new Date("2026-12-22T11:50:00Z"));
    expect(sent[0]).toEqual({
      method: "PATCH",
      filters: {
        id: `eq.${LINK}`,
        purpose: "eq.share",
        or: "(last_opened_at.is.null,last_opened_at.lt.2026-12-22T11:50:00.000Z)",
      },
      body: { last_opened_at: "2026-12-22T12:00:00.000Z" },
    });
  });

  it("deletes one kind, by when it ended", async () => {
    const { count } = await deleteEndedCmsPreviewTokens(client, "editor", new Date("2026-12-21T12:00:00Z"));
    expect(count).toBe(3);
    expect(sent[0]).toMatchObject({
      method: "DELETE",
      filters: { purpose: "eq.editor", expires_at: "lt.2026-12-21T12:00:00.000Z" },
    });
  });
});
