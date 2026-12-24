import { afterAll, beforeEach, spyOn } from "bun:test";
import type { AdminActionInsert } from "@repo/supabase/queries/platform/admin-actions";

/**
 * For a test file of server actions: call it once at the top, and what logged()
 * adds to the admin log ends up in `rows` instead of a database. Every test
 * starts with an empty log.
 */
export async function keepAdminLog() {
  const rows: AdminActionInsert[] = [];
  const insert = spyOn(await import("@repo/supabase/queries/platform/admin-actions"), "insertAdminAction").mockImplementation(
    async (_client, row) => void rows.push(row),
  );
  beforeEach(() => {
    rows.length = 0;
  });
  afterAll(() => insert.mockRestore());
  return { rows, insert };
}
