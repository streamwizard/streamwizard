import { NextResponse } from "next/server";
import { getAdminSession } from "@/lib/auth/admin-session";
import { fetchTwitchMetrics } from "@/lib/twitch/twitch-metrics";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const { session } = await getAdminSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { searchParams } = new URL(request.url);
  const metrics = await fetchTwitchMetrics(searchParams.get("range") ?? "24h", searchParams.get("window") ?? "1h");
  return NextResponse.json({ ...metrics, incomplete: Object.values(metrics).includes(null) });
}
