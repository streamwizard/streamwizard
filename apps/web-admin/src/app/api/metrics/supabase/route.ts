import { NextResponse } from "next/server";
import { getAdminSession } from "@/lib/auth/admin-session";
import { metricsDown } from "@/lib/monitor/metrics-down";
import { fetchSupabaseMetrics } from "@/lib/supabase/supabase-metrics";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const { session } = await getAdminSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { searchParams } = new URL(request.url);
  const fluxRange = searchParams.get("range") ?? "24h";
  const window = searchParams.get("window") ?? "1h";

  try {
    return NextResponse.json(await fetchSupabaseMetrics(fluxRange, window));
  } catch (error) {
    return metricsDown("supabase metrics", error);
  }
}
