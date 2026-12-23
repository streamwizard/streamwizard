import { NextResponse } from "next/server";
import { getAdminSession } from "@/lib/auth/admin-session";
import { fetchHttpMetrics } from "@/lib/http/http-metrics";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const { session } = await getAdminSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { searchParams } = new URL(request.url);
  const fluxRange = searchParams.get("range") ?? "24h";
  const window = searchParams.get("window") ?? "1h";

  const metrics = await fetchHttpMetrics(fluxRange, window);
  return NextResponse.json({ ...metrics, incomplete: Object.values(metrics).includes(null) });
}
