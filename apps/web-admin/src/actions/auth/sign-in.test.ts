import { beforeEach, describe, expect, mock, test } from "bun:test";

type CookieWrite = { name: string; value?: string; [option: string]: unknown };

let written: CookieWrite[];
let deleted: CookieWrite[];
let redirectTo: string | undefined;
let signInFails: boolean;

const realHeaders = await import("next/headers");
mock.module("next/headers", () => ({
  ...realHeaders,
  headers: async () => new Headers({ origin: "https://admin.test" }),
  cookies: async () => ({
    set: (name: string, value: string, options: object) => void written.push({ name, value, ...options }),
    delete: (options: CookieWrite) => void deleted.push(options),
  }),
}));
const realServer = await import("@repo/supabase/next/server");
mock.module("@repo/supabase/next/server", () => ({
  ...realServer,
  createClient: async () => ({
    auth: {
      signInWithOAuth: async ({ options }: { options: { redirectTo: string } }) => {
        redirectTo = options.redirectTo;
        return signInFails
          ? { data: { url: null }, error: new Error("down") }
          : { data: { url: "https://auth.test/authorize" }, error: null };
      },
    },
  }),
}));

const { signInWithTwitch } = await import("./sign-in");

const form = (next?: string) => {
  const data = new FormData();
  if (next !== undefined) data.set("next", next);
  return data;
};

/** Where the action sends the browser. Next's redirect() throws an error that carries the address. */
async function landsOn(data: FormData): Promise<string | undefined> {
  const error = (await signInWithTwitch(data).catch((thrown: unknown) => thrown)) as unknown as { digest?: string };
  return error.digest?.split(";")[2];
}

describe("signInWithTwitch", () => {
  beforeEach(() => {
    written = [];
    deleted = [];
    redirectTo = undefined;
    signInFails = false;
  });

  test("remembers the page in a cookie only the callback gets", async () => {
    expect(await landsOn(form("/content/post-1"))).toBe("https://auth.test/authorize");
    expect(written).toEqual([
      { name: "admin-return-to", value: "/content/post-1", path: "/auth/callback", httpOnly: true, sameSite: "lax", secure: true, maxAge: 600 },
    ]);
  });

  test("the callback address stays exactly the allow-listed one", async () => {
    await landsOn(form("/content/post-1"));
    expect(redirectTo).toBe("https://admin.test/auth/callback");
  });

  test("a missing or unsafe page clears an older one", async () => {
    const unsafe = [form(), form("//evil.example"), form("/\\evil.example"), form("/login"), undefined as unknown as FormData];
    for (const value of unsafe) {
      expect(await landsOn(value)).toBe("https://auth.test/authorize");
    }
    expect(written).toEqual([]);
    expect(deleted).toHaveLength(unsafe.length);
    expect(deleted[0]).toEqual({ name: "admin-return-to", path: "/auth/callback" });
  });

  test("a sign-in that can't start goes back to the login page with the page", async () => {
    signInFails = true;
    expect(await landsOn(form("/users"))).toBe("/login?error=oauth_failed&next=%2Fusers");
  });
});
