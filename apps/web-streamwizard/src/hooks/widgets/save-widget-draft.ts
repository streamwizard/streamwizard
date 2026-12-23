import { toast } from "sonner";
import { updateWidget } from "@/actions/widgets/widget-library";
import { guardRequest } from "@/lib/actions/guard-request";

/**
 * Saves the widget and says in a toast when that fails. `revision` counts the
 * author's edits: edits made while the save ran aren't part of it, so the
 * answer is "saved-older" then and the draft still has something to save.
 */
export async function saveWidgetDraft(
  widgetId: string,
  updates: Parameters<typeof updateWidget>[1],
  revision: { readonly current: number },
): Promise<"failed" | "saved" | "saved-older"> {
  const saving = revision.current;
  const result = await guardRequest(
    () => updateWidget(widgetId, updates),
    "We didn't get an answer. Your changes are still in the editor, so save again once you're back online.",
  );
  if (!result) return "failed";
  if (result.error) {
    toast.error(result.error);
    return "failed";
  }
  return revision.current === saving ? "saved" : "saved-older";
}
