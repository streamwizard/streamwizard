import { z } from "zod";

/*
 * StreamWizard Live, our Android app (mobile/android), and its sign-in link.
 *
 * Twitch sign-in from the app ends on /auth/callback/app of this site. Android opens
 * the app for that address, and only our own app: it checks the signing
 * certificate in /.well-known/assetlinks.json. A phone that didn't check it
 * (yet) opens the page in the browser instead, and the page's button hands the
 * sign-in to the app.
 */

/** The same as `applicationId` in mobile/android/app/build.gradle.kts. */
const PACKAGE_NAME = "com.streamwizard.irl";

/** One SHA-256 certificate fingerprint the way `keytool` prints it, or several with commas in between. */
const FINGERPRINT = "(?:[0-9a-f]{2}:){31}[0-9a-f]{2}";
export const certFingerprintsSchema = z
  .string()
  .regex(new RegExp(`^${FINGERPRINT}(?:\\s*,\\s*${FINGERPRINT})*$`, "i"), "Expected SHA-256 fingerprints like AA:BB:...");

/** The statement list Android reads to verify the app's links. Empty when no certificate is set: no app is ours then. */
export function assetLinks(fingerprints: string | undefined) {
  if (!fingerprints) return [];
  return [
    {
      relation: ["delegate_permission/common.handle_all_urls"],
      target: {
        namespace: "android_app",
        package_name: PACKAGE_NAME,
        sha256_cert_fingerprints: fingerprints.split(",").map((fingerprint) => fingerprint.trim().toUpperCase()),
      },
    },
  ];
}

const signInParamsSchema = z.object({
  code: z.string().regex(/^[A-Za-z0-9_-]{1,200}$/).optional().catch(undefined),
  error: z.string().regex(/^[a-z_]{1,64}$/).optional().catch(undefined),
});

export interface SignInHandover {
  /** Opens the sign-in in our app: the link names its package, so no other app gets it. */
  href: string;
  failed: boolean;
}

/** What Supabase sent back, as a link for the app. Null when the address carries no sign-in. */
export function signInHandover(searchParams: Record<string, string | string[] | undefined>): SignInHandover | null {
  const { code, error } = signInParamsSchema.parse(searchParams);
  const query = error ? `error=${error}` : code ? `code=${code}` : null;
  if (!query) return null;
  return {
    href: `intent://login-callback?${query}#Intent;scheme=${PACKAGE_NAME};package=${PACKAGE_NAME};end`,
    failed: Boolean(error),
  };
}
