import { z } from "zod";
import { guidSchema } from "@repo/schemas/ids";

// The posts opened last in this browser, newest first, for the command menu.
// Only their ids: titles change, and a trashed post has to drop out.

const STORAGE_KEY = "cms-recent-posts";
export const MAX_RECENT_POSTS = 5;

const storedSchema = z.array(guidSchema).max(MAX_RECENT_POSTS);

/** [] when nothing is stored, it isn't readable, or this browser blocks storage. */
export function readRecentPosts(): string[] {
  try {
    return storedSchema.parse(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]"));
  } catch {
    return [];
  }
}

export function rememberPost(id: string) {
  const ids = [id, ...readRecentPosts().filter((other) => other !== id)].slice(0, MAX_RECENT_POSTS);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(ids));
  } catch {
    // Full or blocked storage: the menu just doesn't list it.
  }
}
