import { env } from "@/lib/env";
import { assetLinks } from "@/lib/live-app";

// Read per request, so a new certificate only needs a restart, not a build.
export const dynamic = "force-dynamic";

/** Tells Android which app may open this site's sign-in link (lib/live-app.ts). */
export function GET(): Response {
  return Response.json(assetLinks(env.ANDROID_APP_CERT_SHA256), {
    headers: { "Cache-Control": "public, max-age=300" },
  });
}
