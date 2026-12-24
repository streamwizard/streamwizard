import { describe, expect, it } from "bun:test";
import { join } from "node:path";
import { z } from "zod";
import { actionArea, actionErrorCode } from "./action-failure";

describe("actionArea", () => {
  it("reads the part of the product from every way a tag is written", () => {
    expect(actionArea("workflows.save")).toBe("workflows");
    expect(actionArea("actions/ingest-keys")).toBe("irl");
    expect(actionArea("irl: reset delay")).toBe("irl");
    expect(actionArea("actions/user/setup-blocker")).toBe("account");
    expect(actionArea("node-token: sign")).toBe("cloud_obs");
    expect(actionArea("clips: sync request")).toBe("clips");
  });

  it("never passes on a tag it doesn't know", () => {
    for (const tag of ["", "SecretTitle", "constructor", "toString.save", "something-new.save"]) expect(actionArea(tag)).toBe("other");
  });

  it("knows the tags the server actions use", async () => {
    const actions = join(import.meta.dir, "../../actions");
    const tags = new Set<string>();
    for await (const file of new Bun.Glob("**/*.ts").scan(actions)) {
      if (file.endsWith(".test.ts")) continue;
      const code = await Bun.file(join(actions, file)).text();
      for (const [, tag] of code.matchAll(/\b(?:toActionError|(?:report|count)ActionError)\([^;]*?,\s*["`]([a-z][^"`]*)["`]/g)) tags.add(tag!);
      for (const [, tag] of code.matchAll(/\bconst TAG = "([^"]+)"/g)) tags.add(tag!);
    }
    expect(tags.size).toBeGreaterThan(30);
    expect([...tags].filter((tag) => actionArea(tag) === "other")).toEqual([]);
  });
});

describe("actionErrorCode", () => {
  const http = (status: number) => Object.assign(new Error("Request failed"), { isAxiosError: true, code: "ERR_BAD_REQUEST", response: { status } });

  it("sorts what Twitch, storage and our services answer", () => {
    expect([401, 403, 404, 409, 429, 500, 504].map((status) => actionErrorCode(http(status)))).toEqual([
      "denied",
      "denied",
      "not_found",
      "conflict",
      "rate_limited",
      "service",
      "timeout",
    ]);
    expect(actionErrorCode({ name: "SlowDown", $metadata: { httpStatusCode: 503 } })).toBe("service");
  });

  it("sorts what the database answers", () => {
    const db = (code: string) => ({ code, message: "SecretTitle", details: null, hint: null });
    expect(["23505", "42501", "PGRST116", "57014", "P0001", "PGRST202"].map((code) => actionErrorCode(db(code)))).toEqual([
      "conflict",
      "denied",
      "not_found",
      "timeout",
      "database",
      "database",
    ]);
    expect(actionErrorCode(db(""))).toBe("network");
  });

  it("knows a request that got no answer, also when it is the cause", () => {
    expect(actionErrorCode(Object.assign(new Error("x"), { code: "EPIPE" }))).toBe("network");
    expect(actionErrorCode(new TypeError("fetch failed", { cause: { code: "ECONNREFUSED" } }))).toBe("network");
    expect(actionErrorCode(new DOMException("x", "TimeoutError"))).toBe("timeout");
  });

  it("names the rest without its text", () => {
    expect(actionErrorCode(z.string().safeParse(1).error)).toBe("invalid_data");
    for (const error of [new Error("SecretTitle"), "SecretTitle", null, undefined, { code: "SecretTitle" }]) {
      expect(actionErrorCode(error)).toBe("unknown");
    }
  });
});
