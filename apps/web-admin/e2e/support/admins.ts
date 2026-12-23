import { randomUUID } from "node:crypto";
import { createServerClient, type CookieOptions } from "@supabase/ssr";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { BrowserContext } from "@playwright/test";
import { grantAdminRoleWithoutActor } from "@repo/supabase/queries/auth/roles";
import type { Database } from "@repo/supabase/types/supabase";
import { ADMIN_URL, supabaseStack } from "./env";
import { totpCode } from "./totp";

// Signs test admins in the way the apps do, but for Twitch: the service key
// asks Supabase Auth for a one-time sign-in link instead. The second step is a
// real authenticator code, so the admin app sees an ordinary strong session.

type Client = SupabaseClient<Database>;

let service: Client | undefined;

/** The local database with the service key. */
export function database(): Client {
  const { url, secretKey } = supabaseStack();
  return (service ??= createClient<Database>(url, secretKey, { auth: { persistSession: false, autoRefreshToken: false } }));
}

type Answer = { data: unknown; error: { message: string } | null };

function must<A extends Answer>(answer: A): Extract<A, { error: null }>["data"] {
  if (answer.error) throw new Error(answer.error.message);
  return answer.data;
}

type Cookies = { name: string; value: string; options: CookieOptions }[];

/** Signed in without the second step yet, like after Twitch. `cookies` is what the browser would get. */
async function firstStep(email: string) {
  const { url, publicKey } = supabaseStack();
  const jar = new Map<string, Cookies[number]>();
  const client = createServerClient<Database>(url, publicKey, {
    cookies: {
      getAll: () => [...jar.values()].map(({ name, value }) => ({ name, value })),
      setAll: (cookies) => cookies.forEach((cookie) => (cookie.value ? jar.set(cookie.name, cookie) : jar.delete(cookie.name))),
    },
  });
  const link = must(await database().auth.admin.generateLink({ type: "magiclink", email }));
  must(await client.auth.verifyOtp({ type: "magiclink", token_hash: link.properties.hashed_token }));
  return { client, cookies: () => [...jar.values()] };
}

async function putInBrowser(context: BrowserContext, cookies: Cookies) {
  await context.addCookies(
    cookies.map(({ name, value }) => ({ name, value, url: ADMIN_URL, sameSite: "Lax" as const })),
  );
}

export interface TestAdmin {
  id: string;
  name: string;
  /** Twitch's part of a new sign-in. The admin app asks for the code next. */
  signInFirstStep: (context: BrowserContext) => Promise<void>;
  /** What the authenticator app shows now. */
  code: () => string;
}

/** A new admin with an authenticator, signed in all the way in this browser. */
export async function signedInAdmin(context: BrowserContext): Promise<TestAdmin> {
  const name = `e2e-${randomUUID().slice(0, 8)}`;
  const email = `${name}@local.test`;
  const { user } = must(await database().auth.admin.createUser({ email, email_confirm: true }));
  await grantAdminRoleWithoutActor(database(), user.id);

  const { client, cookies } = await firstStep(email);
  const factor = must(await client.auth.mfa.enroll({ factorType: "totp" }));
  const code = () => totpCode(factor.totp.secret);
  must(await client.auth.mfa.challengeAndVerify({ factorId: factor.id, code: code() }));
  await putInBrowser(context, cookies());

  return {
    id: user.id,
    name,
    code,
    signInFirstStep: async (browser) => putInBrowser(browser, (await firstStep(email)).cookies()),
  };
}
