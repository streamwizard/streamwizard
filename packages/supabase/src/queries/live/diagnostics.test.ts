import { describe, expect, it } from "bun:test";
import { createAnsweringClient } from "../../lib/test-client";
import { getLiveDiagnosticsByRef, insertLiveDiagnostics, listExpiredLiveDiagnostics, listLiveDiagnostics } from "./diagnostics";

const USER = "11111111-1111-4111-8111-111111111111";
const REF = "SWD-7K3M-Q9XA";

describe("insertLiveDiagnostics", () => {
  const row = {
    ref: REF,
    user_id: USER,
    app_version: "1.4.0",
    device: "Pixel",
    android: "16",
    note: "my private note",
    includes_location: false,
    files: [],
    size_bytes: 0,
  };

  it("says when the reference id is taken", async () => {
    expect(await insertLiveDiagnostics(createAnsweringClient([{ data: null }]).client, row)).toBe("stored");
    expect(await insertLiveDiagnostics(createAnsweringClient([{ error: { code: "23505" } }]).client, row)).toBe("ref_taken");
  });

  it("throws another error without what the row held", async () => {
    const refused = { code: "23514", message: "violates check", details: `Failing row contains (${USER}, my private note).` };
    const failure = await insertLiveDiagnostics(createAnsweringClient([{ error: refused }]).client, row).catch((error: unknown) => error);
    expect(failure).toMatchObject({ code: "23514" });
    expect(Bun.inspect(failure)).not.toContain("my private note");
  });
});

describe("listLiveDiagnostics", () => {
  const paramsFor = async (filter: { ref?: string; userId?: string }) => {
    const { client, requests } = createAnsweringClient([{ data: [] }]);
    await listLiveDiagnostics(client, filter, 50);
    return requests[0]!.params;
  };

  it("lists everyone's bundles, one user's, or the one with a reference id", async () => {
    expect(await paramsFor({})).toEqual({ select: "*,user:users(name,email)", order: "created_at.desc", limit: "50" });
    expect(await paramsFor({ userId: USER })).toMatchObject({ user_id: `eq.${USER}` });
    expect(await paramsFor({ ref: REF })).toMatchObject({ ref: `eq.${REF}` });
  });
});

describe("the other reads", () => {
  it("get one bundle by its reference id", async () => {
    const { client, requests } = createAnsweringClient([{ data: [] }]);
    expect(await getLiveDiagnosticsByRef(client, REF)).toBeNull();
    expect(requests[0]!.params).toEqual({ select: "user_id,files,created_at", ref: `eq.${REF}` });
  });

  it("list what expired before a time, oldest first", async () => {
    const { client, requests } = createAnsweringClient([{ data: [] }]);
    await listExpiredLiveDiagnostics(client, new Date("2026-12-18T12:00:00Z"), 100);
    expect(requests[0]!.params).toEqual({
      select: "id,ref,user_id,files",
      expires_at: "lt.2026-12-18T12:00:00.000Z",
      order: "expires_at.asc",
      limit: "100",
    });
  });
});
