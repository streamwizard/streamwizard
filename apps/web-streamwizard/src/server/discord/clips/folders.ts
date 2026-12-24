import "server-only";

import { supabaseAdmin } from "@repo/supabase/next/admin";
import { folderHrefToUrlPath, getClipFolders } from "@repo/supabase/queries/clips/clips";
import type { PickerOption } from "@repo/ui/components/discord/options";
import { ActionError } from "@/lib/action-error";

/** The clip folders of an account for a picker, one in another folder as "Games / Elden Ring". */
export async function listFolderOptions(userId: string): Promise<PickerOption[]> {
  const { data, error } = await getClipFolders(supabaseAdmin, userId);
  if (error) throw error;
  return data
    .map(({ id, href }) => ({ value: id, label: folderHrefToUrlPath(href).replaceAll("/", " / ") }))
    .sort((a, b) => a.label.localeCompare(b.label, "en", { numeric: true }));
}

/** Refuses a folder that isn't of this account, with the same answer as one that is gone. */
export async function checkOwnFolder(userId: string, folderId: string | null): Promise<void> {
  const folders = await listFolderOptions(userId);
  if (!folders.some(({ value }) => value === folderId)) {
    throw new ActionError("That clip folder doesn't exist any more. Reload the page and pick another one.");
  }
}
