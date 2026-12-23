import { expect, test } from "bun:test";
import { createClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";
import { insertOverlayItemsWithFreeIds } from "./overlays";

test("a row that already has the id is skipped, never written over", async () => {
  const sent: Headers[] = [];
  const client = createClient<Database>("http://localhost", "test", {
    global: {
      fetch: (async (_url: string, init: RequestInit) => {
        sent.push(new Headers(init.headers));
        return Response.json([]);
      }) as unknown as typeof fetch,
    },
    auth: { persistSession: false },
  });
  await insertOverlayItemsWithFreeIds(client, [{ id: "a", scene_id: "s", type: "chat_widget", label: "Chat", config: {} }]);
  expect(sent[0]?.get("Prefer")).toContain("resolution=ignore-duplicates");
});
