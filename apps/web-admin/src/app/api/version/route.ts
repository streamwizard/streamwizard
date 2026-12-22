import { NextResponse } from "next/server";
import { getAdminSession } from "@/lib/auth/admin-session";
import { env } from "@/lib/env";

export const dynamic = "force-dynamic";

// Which build answers. A route handler, not a server action: an open tab asks
// this after a deploy, when the actions it knows may be gone.
export async function GET() {
  const { session } = await getAdminSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  return NextResponse.json({ version: env.APP_BUILD_ID ?? null });
}
