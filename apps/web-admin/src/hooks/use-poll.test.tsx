import { afterAll, expect, mock, spyOn, test } from "bun:test";
import { act } from "react";
import { SWRConfig } from "swr";
import { installDom } from "@/lib/test-dom";

const dom = await installDom();
let requests = 0;
spyOn(globalThis, "fetch").mockImplementation((async () => {
  requests++;
  return Response.json({}, { status: 500 });
}) as unknown as typeof fetch);
// The timers that would ask again at the header's 5 seconds: held here, never run.
const planned = new Set<unknown>();
const { setTimeout: realSetTimeout, clearTimeout: realClearTimeout } = globalThis;
spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, ms = 0) => {
  if (ms !== 5_000) return realSetTimeout(run, ms);
  const timer = {};
  planned.add(timer);
  return timer;
}) as unknown as typeof setTimeout);
spyOn(globalThis, "clearTimeout").mockImplementation(((timer: Timer) => {
  if (!planned.delete(timer)) realClearTimeout(timer);
}) as typeof clearTimeout);
const { usePoll } = await import("./use-poll");

afterAll(async () => {
  await dom.unmount();
  mock.restore();
  await dom.restore();
});

test("asking in between while requests fail doesn't add to the ones already planned", async () => {
  let ask: () => Promise<unknown> = async () => {};
  function Numbers() {
    ask = usePoll("/api/numbers").mutate;
    return null;
  }
  await dom.render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <Numbers />
    </SWRConfig>,
  );
  await dom.until(() => requests === 1);
  const before = planned.size;
  for (let i = 0; i < 5; i++) await act(async () => void (await ask()));
  expect(requests).toBe(6);
  expect(planned.size).toBe(before);
});
