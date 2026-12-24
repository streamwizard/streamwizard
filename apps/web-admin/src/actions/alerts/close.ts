"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { guidSchema } from "@repo/schemas/ids";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { closeAlertState } from "@repo/supabase/queries/alerts/alerts";
import { toActionError, type ActionResult } from "@/lib/actions/action-error";
import { logged } from "@/lib/admin-log/logged";
import { requireAdmin } from "@/lib/auth/admin-context";

const closeSchema = z.object({ stateId: guidSchema });

/** Closes an alert about something that is gone and will never report again. */
export async function closeAlert(input: { stateId: string }): Promise<ActionResult> {
  try {
    const userId = await requireAdmin();
    const parsed = closeSchema.safeParse(input);
    if (!parsed.success) return { error: "That alert is gone. Reload the page." };

    await logged(userId, "alerts.close", { target: parsed.data.stateId }, () => closeAlertState(supabaseAdmin, parsed.data.stateId));

    revalidatePath("/alerts");
    return { error: null };
  } catch (error) {
    return toActionError(error, "alerts.close", "Couldn't close the alert. Try again?");
  }
}
