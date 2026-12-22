import { expect, test } from "bun:test";
import { createAutosave, type AutosaveStatus } from "@/lib/autosave";
import type { SaveOutcome } from "@/lib/save-chain";

/** An editor without a copy in the browser and without tries of its own, like the Discord messages. */
function openMessage(save: (text: string) => Promise<SaveOutcome>) {
  const statuses: AutosaveStatus[] = [];
  const timers = new Map<number, () => void>();
  let count = 0;
  const autosave = createAutosave({
    initial: "",
    save,
    onStatus: (status) => void statuses.push(status),
    timers: {
      set: (run) => (timers.set(++count, run), count),
      clear: (timer) => void timers.delete(timer as number),
    },
  });
  return { autosave, statuses, timers };
}

test("each keystroke starts the pause again, and the same value doesn't", () => {
  const { autosave, statuses, timers } = openMessage(async () => true);
  autosave.change("a");
  autosave.change("ab");
  autosave.change("ab");
  expect([...timers.keys()]).toEqual([2]);
  expect(statuses).toEqual(["saving", "saving"]);
});

test("a save that fails or throws waits for the next edit", async () => {
  for (const save of [async () => false, () => Promise.reject(new Error("offline"))]) {
    const { autosave, statuses, timers } = openMessage(save);
    autosave.change("a");
    expect(await autosave.flush()).toBe(false);
    expect(statuses.at(-1)).toBe("error");
    expect(timers.size).toBe(0);
    expect(autosave.hasUnsaved()).toBe(true);
  }
});

test("closing sends what is unsaved, and nothing when all of it is saved", async () => {
  const sent: string[] = [];
  const { autosave, timers } = openMessage(async (text) => sent.push(text) > 0);
  autosave.open()();
  autosave.change("a");
  autosave.open()();
  await autosave.flush();
  expect(sent).toEqual(["a"]);
  expect(timers.size).toBe(0);
});
