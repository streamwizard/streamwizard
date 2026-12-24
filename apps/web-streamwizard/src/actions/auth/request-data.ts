"use server";

import { exportUserData } from "@repo/supabase/queries/users/data-export";
import { createAdminClient } from "@repo/supabase/next/admin";

import { reportActionError } from "@/lib/action-error";
import { tryAuthContext } from "@/lib/auth";
import { track } from "@/lib/tracking/track";

export async function requestUserData() {
  const ctx = await tryAuthContext();
  if (!ctx) return { data: null, error: "Unauthorized" };

  try {
    // Service role: some of the user's tables give users no read access
    // through RLS. Both ids come from the session, never from the client.
    const data = await exportUserData(createAdminClient(), {
      userId: ctx.user.id,
      broadcasterId: ctx.broadcasterId,
    });
    await track("data_export_requested", {}, ctx.user);
    return { data, error: null };
  } catch (err) {
    // Fail the whole export rather than hand back a partial file that looks
    // complete — this is the user's "download my data" request.
    reportActionError(err, "request-data.requestUserData");
    return { data: null, error: "Failed to retrieve your data. Please try again." };
  }
}
