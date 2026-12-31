import { expect, test } from "bun:test";
import { ctx, servicesWith } from "../twitch/test-kit";
import type { BoundHandler, StepServices } from "../types";
import { queueEmptyHandler, queueNextHandler, queueOpenHandler } from "./queue";

const run = (handler: BoundHandler, config: object, queue: Partial<StepServices["queue"]>, typed = "") => {
  const services = servicesWith({});
  return handler.run({ config, scope: { event: { firstWord: typed } }, ctx, services: { ...services, queue: { ...services.queue, waiting: async () => 10, ...queue } } });
};

test("opens and closes it, and says so when it already was", async () => {
  expect(await run(queueOpenHandler, { to: "open" }, {})).toMatchObject({ way: "path:done", outputs: { waiting: 10 } });
  expect(await run(queueOpenHandler, { to: "close" }, { setOpen: async (_user, open) => open })).toMatchObject({ way: "path:already", message: "The queue was already closed" });
});

test("a second try after a failed count still says it opened", async () => {
  let isOpen = false;
  let counts = 0;
  const queue: Partial<StepServices["queue"]> = {
    setOpen: async (_user, open) => {
      const changed = isOpen !== open;
      isOpen = open;
      return changed;
    },
    waiting: async () => {
      if (++counts === 1) throw new Error("away");
      return 3;
    },
  };
  await expect(run(queueOpenHandler, { to: "open" }, queue)).rejects.toThrow("away");
  expect(await run(queueOpenHandler, { to: "open" }, queue)).toMatchObject({ way: "path:done", message: "The queue is open", outputs: { waiting: 3 } });
});

test("takes as many as they type, or as the streamer set", async () => {
  const asked: unknown[] = [];
  const next: StepServices["queue"]["next"] = async (_user, count, key, depth) => (asked.push([count, key, depth]), [{ name: "Anna", game_name: "AnnaPlays", twitch_user_id: "1" }, { name: "Ben", game_name: null, twitch_user_id: "2" }]);
  for (const typed of ["2", "", "please", "999", "0"]) await run(queueNextHandler, { count: "{{ event.firstWord }}" }, { next }, typed);
  expect(asked).toEqual([2, undefined, undefined, 50, 1].map((count) => [count, "x", 1]));
  expect(await run(queueNextHandler, { count: "" }, { next })).toMatchObject({ way: "path:done", outputs: { names: "Anna and Ben", mentions: "@Anna and @Ben", gameNames: "AnnaPlays and Ben", count: 2, waiting: 10 } });
  expect(await run(queueNextHandler, { count: "" }, {})).toMatchObject({ way: "path:nobody", outputs: { count: 0, names: "" } });
});

test("empties it, and knows when nobody was there", async () => {
  expect(await run(queueEmptyHandler, {}, { empty: async () => 4 })).toMatchObject({ way: "path:done", outputs: { count: 4 } });
  expect(await run(queueEmptyHandler, {}, {})).toMatchObject({ way: "path:nobody" });
});
