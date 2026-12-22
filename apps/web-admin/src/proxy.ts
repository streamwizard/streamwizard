import { refreshSession } from "@repo/supabase/next/proxy";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { getAdminRoleId } from "@repo/supabase/queries/auth/roles";
import { isStrongSession, type JwtPayload } from "@repo/supabase/auth/session-strength";
import { reportError } from "@repo/sentry";
import { createReportThrottle } from "@repo/sentry/throttle";
import { NextResponse, type NextRequest } from "next/server";
import { isPublicPath } from "@/lib/auth/public-paths";
import { adminReturnPath, withReturnPath } from "@/lib/auth/return-path";
import { SIGN_IN_PROBLEMS, type SignInProblem } from "@/lib/auth/sign-in-problem";
import { signInUnavailablePage } from "@/lib/auth/unavailable-page";
import { buildCsp } from "@/lib/csp";
import { env } from "@/lib/env";

// Every path but the public ones (lib/auth/public-paths) is denied here, before
// any page runs: a layout gate alone is not enough, because App Router renders
// a page's segments in parallel with its layout (and RSC requests can skip
// shared layouts), so a page's service-role reads would still stream out.

// These can fail on every request for as long as an outage lasts.
const shouldReport = createReportThrottle({ intervalMs: 60 * 60_000 });

/**
 * Same rule as getAdminSession, minus the factor inventory the auth pages need.
 * Null means "let them in"; everything that isn't a clear yes is a problem.
 */
async function findProblem(claims: JwtPayload | null, authDown: boolean): Promise<SignInProblem | null> {
  if (authDown) {
    if (shouldReport("auth")) console.warn("[proxy] Supabase Auth didn't answer; refusing until it does");
    return "unavailable";
  }
  if (!claims?.sub) return "signed-out";
  try {
    if (!(await getAdminRoleId(supabaseAdmin, claims.sub))) return "no-access";
  } catch (error) {
    if (shouldReport("role")) reportError(error, "proxy.role-lookup");
    return "unavailable";
  }
  return isStrongSession(claims) ? null : "verify";
}

// /auth/verify sends admins with no factor yet on to /auth/setup.
const SIGN_IN_PAGES = {
  "signed-out": "/login?error=signin_required",
  verify: "/auth/verify",
  "no-access": "/no-access",
} as const;

/** The page the request was for, to come back to after signing in. Only a GET can be repeated. */
function returnPathOf(request: NextRequest): string | null {
  if (request.method !== "GET") return null;
  const url = request.nextUrl.clone();
  // Added by the router to its own data requests, not part of the page's URL.
  if (url.searchParams.has("_rsc")) url.searchParams.delete("_rsc");
  return adminReturnPath(url.pathname + url.search);
}

function refuse(request: NextRequest, problem: SignInProblem): NextResponse {
  const { status, message } = SIGN_IN_PROBLEMS[problem];
  if (request.method === "POST" && request.headers.has("next-action")) {
    // A server action can't follow a redirect to a page. The type has to be
    // exactly "text/plain": only then does Next's action caller reject with the
    // body as the error message.
    return new NextResponse(message, { status, headers: { "Content-Type": "text/plain", "Cache-Control": "no-store" } });
  }
  if (problem === "unavailable") return signInUnavailablePage();
  return NextResponse.redirect(new URL(withReturnPath(SIGN_IN_PAGES[problem], returnPathOf(request)), request.url));
}

export async function proxy(request: NextRequest) {
  // Per-request nonce'd CSP. The header must be on the *request* before
  // refreshSession builds its pass-through response (Next reads the nonce from
  // the forwarded request header to tag its inline scripts) and on the
  // *response* (so the browser enforces it). A static header without a nonce
  // would need script-src 'unsafe-inline', defeating CSP's XSS protection.
  const nonce = btoa(crypto.randomUUID());
  const csp = buildCsp(nonce);
  request.headers.set("content-security-policy", csp);
  // Next reads the nonce from the CSP header for its own inline scripts, but
  // next-themes' anti-flash script can't see it. Expose it so the root layout
  // can pass it to the ThemeProvider.
  request.headers.set("x-nonce", nonce);

  const session = await refreshSession(request);
  let response = session.response;
  if (!isPublicPath(request.nextUrl.pathname)) {
    const problem = await findProblem(session.claims, session.authDown);
    if (problem) {
      const refusal = refuse(request, problem);
      // Keep any cookies the session refresh just rotated. Not when Auth is
      // down: the client may have dropped a session that is still good.
      if (!session.authDown) for (const cookie of response.cookies.getAll()) refusal.cookies.set(cookie);
      response = refusal;
    }
  }
  // In dev the policy is report-only: nothing is blocked (local Supabase and
  // ws-server run on plain http/ws), but violations still log to the browser
  // console so missing directives surface before staging. The *request* header
  // above must keep the enforcing name either way — Next reads the nonce from it.
  const responseHeader =
    env.NODE_ENV === "development" ? "Content-Security-Policy-Report-Only" : "Content-Security-Policy";
  response.headers.set(responseHeader, csp);
  return response;
}

// Every path except Next's own output (/_next/…) and the three icon files.
// No "skip anything with a file extension" rule: dynamic routes accept such
// paths (/discord/tickets/12.css renders ticket 12), and a skipped request
// skips the admin gate and the CSP with it (SW-485). The icons are skipped so
// the login page can show them to signed-out visitors. Next reads this
// statically, so it has to stay an inline string literal.
export const config = {
  matcher: ["/((?!_next/|favicon\\.ico$|icon\\.png$|apple-icon\\.png$).*)"],
};
