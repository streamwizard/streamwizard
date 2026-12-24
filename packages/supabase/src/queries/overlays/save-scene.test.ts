import { expect, test } from "bun:test";
import { createClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";
import { saveOverlayScene } from "./save-scene";

const scene = { id: "scene-1", width: 1920, height: 1080 } as Parameters<typeof saveOverlayScene>[1]["scene"];

/** Saves an overlay without items while the request ends in `answer`. */
function save(answer: () => Response | Promise<Response>) {
  const client = createClient<Database>("http://localhost", "test", {
    global: { fetch: (async () => answer()) as unknown as typeof fetch },
    auth: { persistSession: false },
  });
  const changes = { width: 1280, height: 720, items: [], deletedItemIds: [], groups: [], deletedGroupIds: [] };
  return saveOverlayScene(client, { scene, items: [], groups: [] }, changes);
}
const refusal = (code: string) => () => Response.json({ code, message: "no", details: null, hint: null }, { status: 400 });

test("a save gives the scene and the rows as stored", async () => {
  const stored = { scene: { ...scene, width: 1280, height: 720 }, items: [] };
  expect(await save(() => Response.json(stored))).toEqual({
    data: stored as never,
    error: null,
    changedMeanwhile: false,
    unanswered: false,
  });
});

test("an overlay that changed since it was read is told apart from any other refusal", async () => {
  expect(await save(refusal("OV409"))).toMatchObject({ data: null, changedMeanwhile: true, unanswered: false });
  const blocked = () => new Response("<html>403 Forbidden</html>", { status: 403 });
  for (const answer of [refusal("23514"), blocked]) {
    expect(await save(answer)).toMatchObject({ data: null, changedMeanwhile: false, unanswered: false });
  }
});

test.each([
  ["a connection that is cut off", () => Promise.reject(new TypeError("fetch failed"))],
  ["a gateway that stopped waiting", () => new Response("<html>504 Gateway Time-out</html>", { status: 504 })],
])("%s gives no answer", async (_what, answer) => {
  expect(await save(answer)).toMatchObject({ data: null, changedMeanwhile: false, unanswered: true });
});
