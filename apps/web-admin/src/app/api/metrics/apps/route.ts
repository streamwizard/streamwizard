import { NextResponse } from "next/server";
import {
  assertAppEnv,
  assertAppName,
  assertValidFluxDuration,
  emptyAppHistory,
  emptyServerHistory,
  queryAppHistory,
  queryServerHistory,
} from "@repo/metrics";
import { getAdminSession } from "@/lib/auth/admin-session";
import { serverDataCollected } from "@/lib/apps/apps";
import { metricsDown } from "@/lib/monitor/metrics-down";

export const dynamic = "force-dynamic";

/**
 * Chart refresh for the /apps pages.
 * - `?env=prod&app=rest-api` → every series of that app
 * - `?server=1`              → every series of the Dokploy server
 * Plus `range` and `window` (Flux durations) from the header controls.
 */
export async function GET(request: Request) {
  const { session } = await getAdminSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { searchParams } = new URL(request.url);
  const range = searchParams.get("range") ?? "24h";
  const window = searchParams.get("window") ?? "1h";
  let target: { env: ReturnType<typeof assertAppEnv>; app: ReturnType<typeof assertAppName> } | null = null;
  try {
    assertValidFluxDuration(range, "range");
    assertValidFluxDuration(window, "window");
    if (!searchParams.has("server")) {
      target = { env: assertAppEnv(searchParams.get("env") ?? ""), app: assertAppName(searchParams.get("app") ?? "") };
    }
  } catch (error) {
    return NextResponse.json({ error: (error as Error).message }, { status: 400 });
  }

  // No server data in this environment: that is an answer, not a failure.
  if (!serverDataCollected()) return NextResponse.json(target ? emptyAppHistory() : emptyServerHistory());
  try {
    return NextResponse.json(target ? await queryAppHistory(target.env, target.app, range, window) : await queryServerHistory(range, window));
  } catch (error) {
    return metricsDown("apps metrics", error);
  }
}
