// Why a post can't be edited as it is, and the way out of it. One reason at a
// time, so an editor shows one message with buttons that belong to it. Slow or
// failed saving isn't a reason: the text waits in the browser, and typing goes on.

/** The reasons that also make a post read-only. */
export type ReadOnlyReason = "trash" | "newer";

export type EditLock =
  | { reason: "trash"; action: "restore"; readOnly: true }
  | { reason: "newer"; action: "reload"; readOnly: true }
  /** Typing goes on during a conflict. It only waits for an answer before it saves. */
  | { reason: "conflict"; action: "choose"; readOnly: false };

export interface PostStanding {
  inTrash: boolean;
  /** Its text was made with a newer version of the editor than this one. */
  newer: boolean;
  /** Someone else changed the same thing, and nobody chose yet. */
  conflict: boolean;
}

/** The reason that comes first, or null when nothing is in the way. */
export function editLock({ inTrash, newer, conflict }: PostStanding): EditLock | null {
  if (inTrash) return { reason: "trash", action: "restore", readOnly: true };
  if (newer) return { reason: "newer", action: "reload", readOnly: true };
  if (conflict) return { reason: "conflict", action: "choose", readOnly: false };
  return null;
}
