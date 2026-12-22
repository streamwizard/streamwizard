import { env } from "@/lib/env";

/** The admin app's origin (CMS_ADMIN_URL), allowed to frame draft previews. Null when unset or invalid. */
export function adminOrigin(): string | null {
  try {
    return env.CMS_ADMIN_URL ? new URL(env.CMS_ADMIN_URL).origin : null;
  } catch {
    return null;
  }
}

/** Who a preview talks to: the editor, on a link it made for itself. A shared link's page talks to nobody. */
export function editorOriginFor(purpose: string): string | null {
  return purpose === "editor" ? adminOrigin() : null;
}
