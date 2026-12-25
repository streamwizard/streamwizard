import { afterAll, beforeEach, describe, expect, it } from "bun:test";
import { env } from "@/lib/env";
import { adminOrigin, editorOriginFor } from "./admin-origin";

const before = env.WEB_ADMIN_URL;
const set = (url: string | undefined) => Object.assign(env, { WEB_ADMIN_URL: url });
beforeEach(() => set("https://admin.example/content"));
afterAll(() => set(before));

describe("editorOriginFor", () => {
  it("is the admin's exact origin on a link the editor made", () => {
    expect(editorOriginFor("editor")).toBe("https://admin.example");
  });

  it("is nobody on a shared link", () => {
    expect(editorOriginFor("share")).toBeNull();
  });

  it.each([undefined, "", "not a url"])("is nobody when the admin's address is %p", (url) => {
    set(url);
    expect(adminOrigin()).toBeNull();
    expect(editorOriginFor("editor")).toBeNull();
  });
});
