import { NextResponse } from "next/server";

import { createClient } from "@repo/supabase/next/server";
import { reportError } from "@repo/sentry";
import { env } from "@/lib/env";
import { safeNextPath } from "@/lib/safe-next-path";
import { twitchAuthorizationUrl } from "@/lib/twitch/twitch-authorize";
import { authorizeTwitchFeatureSchema } from "@/schemas/auth";

/**
 * Dev only: a plain link that grants a Twitch scope feature set, for tools
 * outside the dashboard (the Minecraft ws-console asks for `minecraft` this
 * way). Same flow as the authorizeTwitchFeature server action, so a product
 * set is still only requested for an account holding the product. Answers 404
 * outside development: production asks from the dashboard UI.
 *
 * GET /auth/twitch/grant?feature=minecraft&next=/dashboard
 */
export async function GET(request: Request) {
  if (env.NODE_ENV !== "development") return new NextResponse("Not Found", { status: 404 });

  const requestUrl = new URL(request.url);
  const origin = requestUrl.origin;
  const parsed = authorizeTwitchFeatureSchema.safeParse({
    feature: requestUrl.searchParams.get("feature"),
    next: requestUrl.searchParams.get("next") ?? "/dashboard",
  });
  if (!parsed.success) return new NextResponse("Unknown feature", { status: 400 });
  const next = safeNextPath(parsed.data.next) ?? "/dashboard";

  const supabase = await createClient();
  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError || !userData.user) {
    return NextResponse.redirect(`${origin}/login?next=${encodeURIComponent(requestUrl.pathname + requestUrl.search)}`);
  }

  try {
    const url = await twitchAuthorizationUrl(supabase, { requested: parsed.data.feature, next, origin });
    return NextResponse.redirect(url ?? `${origin}${next}`);
  } catch (error) {
    reportError(error, "auth/twitch/grant: authorization failed");
    return NextResponse.redirect(`${origin}/error?code=auth`);
  }
}
