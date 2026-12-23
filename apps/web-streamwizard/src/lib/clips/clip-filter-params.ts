import { endOfDay, startOfDay } from "date-fns";
import type { ClipSearchParams } from "@/types/pages";

/**
 * The query string of the clips page after changing some filters; `null` or
 * empty text removes one. Any change goes back to the first page, because the
 * current page may not exist in the new results.
 */
export function withClipFilters(current: string, updates: Record<string, string | null>): string {
  const params = new URLSearchParams(current);
  const before = params.toString();
  for (const [key, value] of Object.entries(updates)) {
    if (value) params.set(key, value);
    else params.delete(key);
  }
  if (params.toString() !== before) params.delete("page");
  return params.toString();
}

/** The date filters for a picked range, from the start of its first day to the end of its last. */
export function clipDateParams(range: { from?: Date; to?: Date } | undefined) {
  return {
    start_date: range?.from ? startOfDay(range.from).toISOString() : null,
    end_date: range?.to ? endOfDay(range.to).toISOString() : null,
  };
}

const FILTER_KEYS = ["game_id", "creator_id", "broadcaster_id", "is_featured", "start_date", "end_date", "search_query"] as const;

export function hasClipFilters(params: ClipSearchParams): boolean {
  return FILTER_KEYS.some((key) => params[key]);
}
