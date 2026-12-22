import { NextResponse } from "next/server";
import { SIGN_IN_PROBLEMS } from "@/lib/auth/sign-in-problem";

// Written out here because no page of the app may run before the sign-in is
// checked. The address stays the page the admin asked for, so a reload is the
// retry. Keep it static: nothing from the request goes in.
const HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark light">
<title>Can't check your sign-in</title>
<style>
body { margin: 0; min-height: 100vh; display: grid; place-items: center; font: 16px/1.5 system-ui, sans-serif; }
main { max-width: 24rem; padding: 2rem; text-align: center; }
h1 { font-size: 1.25rem; }
</style>
</head>
<body>
<main>
<h1>Can't check your sign-in right now</h1>
<p>The sign-in service didn't answer. You're probably still signed in.</p>
<p><a href="">Try again</a></p>
</main>
</body>
</html>
`;

/** What a page request gets while Supabase can't say who is asking. */
export function signInUnavailablePage(): NextResponse {
  return new NextResponse(HTML, {
    status: SIGN_IN_PROBLEMS.unavailable.status,
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Retry-After": "60" },
  });
}
