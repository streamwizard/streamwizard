import { NextResponse } from "next/server";
import { getAdminSession } from "@/lib/auth/admin-session";
import { readServiceStatus } from "@/lib/status/service-status";

export const dynamic = "force-dynamic";

export async function GET() {
  const { session } = await getAdminSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return NextResponse.json(await readServiceStatus());
}
