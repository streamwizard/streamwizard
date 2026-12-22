import { NextResponse, type NextRequest } from "next/server";
import { createRouteHandlerClient } from "@repo/supabase/next/server";
import { reportError } from "@repo/sentry";
import { adminReturnPath, RETURN_COOKIE, withReturnPath } from "@/lib/auth/return-path";

// Relative Location headers are resolved by the browser against the origin it
// is already on, so redirects stay same-origin by construction — no need to
// reconstruct our own origin from config or (spoofable) Host headers.
// NextResponse.redirect() only accepts absolute URLs, hence the manual 307.
function redirectTo(path: string): NextResponse {
  return new NextResponse(null, { status: 307, headers: { Location: path } });
}

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const code = searchParams.get("code");
  // Set by the sign-in action, and checked again here: a cookie is input too.
  const returnPath = adminReturnPath(request.cookies.get(RETURN_COOKIE.name)?.value);
  const failed = (error: string) => redirectTo(withReturnPath(`/login?error=${error}`, returnPath));
  // Supabase/Twitch hand back ?error=... when the user denies consent or the
  // provider itself fails — surface it instead of a bare code check.
  const providerError = searchParams.get("error_description") ?? searchParams.get("error");

  if (providerError) {
    console.warn("[web-admin] OAuth provider returned an error:", providerError);
    return failed("oauth_failed");
  }

  if (!code) {
    console.warn("[web-admin] Auth callback reached with no ?code param");
    return failed("oauth_failed");
  }

  // Build the success response up front so the session cookies land directly
  // on the redirect we return. Writing them via next/headers cookies() and
  // returning a separately-constructed response dropped the Set-Cookie behind
  // the staging proxy, so the dashboard gate saw "Auth session missing!".
  // The page still has its own gate: without the authenticator code the proxy
  // sends this on to /auth/verify, with the same return path.
  const response = redirectTo(returnPath ?? "/ws");
  response.cookies.set(RETURN_COOKIE.name, "", { ...RETURN_COOKIE.options, maxAge: 0 });
  const supabase = createRouteHandlerClient(request, response);
  const { data, error } = await supabase.auth.exchangeCodeForSession(code);

  if (error) {
    reportError(error, "auth-callback: code exchange", { status: error.status, code: error.code });
    return failed("oauth_failed");
  }

  // Exchange can succeed yet leave no persisted session if the Supabase client
  // is misconfigured (e.g. an empty NEXT_PUBLIC_SUPABASE_URL) — catch it here
  // so it doesn't look like a silent bounce off the dashboard layout.
  if (!data.session) {
    reportError(new Error("Code exchanged but no session was returned"), "auth-callback: no session");
    return failed("session_failed");
  }

  return response;
}
