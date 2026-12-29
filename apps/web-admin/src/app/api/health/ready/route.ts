import { createAppReadyCheck } from "@repo/supabase/next/ready";
import { NextResponse } from "next/server";
import { env } from "@/lib/env";

// Whether this app reaches the database and rest-api, for the alert rule
// probe.app_not_ready. Always a 200: the app itself is fine. Docker looks at
// /api/health, which checks nothing but the app.
export const dynamic = "force-dynamic";

const readiness = createAppReadyCheck(env.STREAMWIZARD_API_URL);

export async function GET() {
  return NextResponse.json(await readiness());
}
