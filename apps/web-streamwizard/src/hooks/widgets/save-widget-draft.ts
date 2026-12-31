import { toast } from "sonner";
import { publishWidgetToLibrary, updateWidget } from "@/actions/widgets/widget-library";
import { cacheSavedWidget } from "@/lib/overlays/widget-cache";
import { guardRequest } from "@/lib/actions/guard-request";
import type { Widget } from "@/types/widgets";

type WidgetUpdates = Omit<Parameters<typeof updateWidget>[1], "version">;
type WidgetListing = Omit<Parameters<typeof publishWidgetToLibrary>[1], "version">;

/** Longer than the default: the message says what to do next. */
const ERROR_TOAST_MS = 10_000;

/** The widget as the code editor knows it to be stored. Every save is based on it. */
export interface StoredWidget {
  widget: Widget;
  /** Missing when the last save was answered without one; the next save then goes without the check. */
  version: string | undefined;
  /** A save that got no answer. It may have been stored, so the next save sends it once more first. */
  unconfirmed: WidgetUpdates | null;
  /** The save under way. The next one waits for it, since it is based on what that one stores. */
  underWay: Promise<unknown>;
}

export function storedWidget(widget: Widget): StoredWidget {
  return { widget, version: widget.updated_at, unconfirmed: null, underWay: Promise.resolve() };
}

async function send(stored: StoredWidget, updates: WidgetUpdates): Promise<boolean> {
  const result = await guardRequest(
    () => updateWidget(stored.widget.id, { ...updates, version: stored.version }),
    "We didn't get an answer. Your changes are still in the editor, so save again once you're back online.",
  );
  stored.unconfirmed = result ? null : updates;
  if (!result) return false;
  if (result.error) {
    toast.error(result.error, { duration: ERROR_TOAST_MS });
    return false;
  }
  stored.version = result.version;
  if (result.version) {
    stored.widget = { ...stored.widget, ...updates, updated_at: result.version };
    cacheSavedWidget(stored.widget);
  }
  return true;
}

/**
 * Saves the widget and says in a toast when that fails. `revision` counts the
 * author's edits: edits made while the save ran aren't part of it, so the
 * answer is "saved-older" then and the draft still has something to save.
 */
export function saveWidgetDraft(
  stored: StoredWidget,
  updates: WidgetUpdates,
  revision: { readonly current: number },
): Promise<"failed" | "saved" | "saved-older"> {
  const saving = revision.current;
  const save = stored.underWay.then(async () => {
    if (stored.unconfirmed && !(await send(stored, stored.unconfirmed))) return "failed";
    if (!(await send(stored, updates))) return "failed";
    return revision.current === saving ? "saved" : "saved-older";
  });
  stored.underWay = save.catch(() => {});
  return save;
}

/**
 * Submits the widget for review. What is submitted is a copy of the stored
 * widget, so pass `save` while the draft has unsaved changes: when it answers
 * false, nothing is submitted. False here means not submitted; a toast said why.
 */
export async function submitWidgetDraft(
  stored: StoredWidget,
  listing: WidgetListing,
  save: (() => Promise<boolean>) | null,
): Promise<boolean> {
  if (save && !(await save())) return false;
  const { error } = await publishWidgetToLibrary(stored.widget.id, { ...listing, version: stored.version });
  if (error) toast.error(error, { duration: ERROR_TOAST_MS });
  return !error;
}
