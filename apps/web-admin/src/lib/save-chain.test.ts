import { describe, expect, test } from "bun:test";
import { createSaveChain } from "@/lib/save-chain";

/** A server that answers when the test says so, and counts how many saves are on their way. */
function slowServer() {
  const received: string[] = [];
  const waiting: ((ok: boolean) => void)[] = [];
  let most = 0;
  return {
    received,
    mostAtOnce: () => most,
    save: (value: string) => {
      received.push(value);
      return new Promise<boolean>((resolve) => {
        waiting.push(resolve);
        most = Math.max(most, waiting.length);
      });
    },
    /** Answers the oldest save, then lets what follows from it run. */
    answer: async (ok = true) => {
      waiting.shift()?.(ok);
      await settle();
    },
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("flush", () => {
  test("saves nothing when nothing changed", async () => {
    const server = slowServer();
    expect(await createSaveChain("a").flush(server.save)).toBe(true);
    expect(server.received).toEqual([]);
  });

  test("two flushes waiting on a slow save never send at the same time", async () => {
    const server = slowServer();
    const chain = createSaveChain("a");
    chain.change("ab");
    const first = chain.flush(server.save);
    await settle();
    chain.change("abc");
    const others = [chain.flush(server.save), chain.flush(server.save)];
    await server.answer();
    await server.answer();
    expect(await Promise.all([first, ...others])).toEqual([true, true, true]);
    expect(server.received).toEqual(["ab", "abc"]);
    expect(server.mostAtOnce()).toBe(1);
  });

  test("a failed or thrown save keeps the text unsaved, and the next flush sends it again", async () => {
    const chain = createSaveChain("a");
    chain.change("ab");
    expect(await chain.flush(async () => false)).toBe(false);
    expect(await chain.flush(() => Promise.reject(new Error("offline")))).toBe(false);
    expect(chain.hasUnsaved()).toBe(true);
    const server = slowServer();
    const retry = chain.flush(server.save);
    await settle();
    await server.answer();
    expect(await retry).toBe(true);
    expect(server.received).toEqual(["ab"]);
  });
});

describe("flushThen", () => {
  test("runs the job after the save, and a later save waits for the job", async () => {
    const server = slowServer();
    const chain = createSaveChain("a");
    chain.change("ab");
    let finish = (_: string) => {};
    const job = chain.flushThen(server.save, () => new Promise<string>((resolve) => (finish = resolve)));
    await settle();
    await server.answer();
    chain.change("abc");
    const later = chain.flush(server.save);
    await settle();
    expect(server.received).toEqual(["ab"]);
    finish("published");
    expect(await job).toBe("published");
    await settle();
    await server.answer();
    expect(await later).toBe(true);
    expect(server.received).toEqual(["ab", "abc"]);
  });

  test("a failed save resolves to null and the job never runs", async () => {
    const chain = createSaveChain("a");
    chain.change("ab");
    let ran = false;
    const job = async () => {
      ran = true;
      return "published";
    };
    expect(await chain.flushThen(async () => false, job)).toBeNull();
    expect(ran).toBe(false);
  });

  test("a job that throws tells whoever asked, and saving goes on", async () => {
    const chain = createSaveChain("a");
    await expect(chain.flushThen(async () => true, () => Promise.reject(new Error("offline")))).rejects.toThrow("offline");
    chain.change("ab");
    expect(await chain.flush(async () => true)).toBe(true);
  });
});

describe("force", () => {
  test("sends the newest text, not the text from when it was asked", async () => {
    const server = slowServer();
    const chain = createSaveChain("a");
    chain.change("ab");
    void chain.flush(server.save);
    await settle();
    const version = chain.force(server.save);
    chain.change("abc");
    await server.answer(); // the autosave of "ab" lands and the flush goes on with "abc"
    await server.answer();
    await server.answer(); // the version
    expect(await version).toBe(true);
    expect(server.received).toEqual(["ab", "abc", "abc"]);
    expect(server.mostAtOnce()).toBe(1);
  });

  test("text typed while it saves is still unsaved, and an autosave waits its turn", async () => {
    const server = slowServer();
    const chain = createSaveChain("a");
    const version = chain.force(server.save);
    await settle();
    chain.change("ab");
    const autosave = chain.flush(server.save);
    await settle();
    expect(server.received).toEqual(["a"]);
    await server.answer();
    expect(await version).toBe(true);
    expect(chain.hasUnsaved()).toBe(true);
    await server.answer();
    expect(await autosave).toBe(true);
    expect(server.received).toEqual(["a", "ab"]);
  });

  test("ignores a repeat while one is running, and takes the next one after it", async () => {
    const server = slowServer();
    const chain = createSaveChain("a");
    const version = chain.force(server.save);
    expect(chain.force(server.save)).toBeNull();
    await settle();
    expect(chain.force(server.save)).toBeNull();
    await server.answer();
    await version;
    expect(server.received).toEqual(["a"]);
    expect(chain.force(server.save)).not.toBeNull();
  });
});

describe("hasUnsaved", () => {
  test("is true while the save is on its way and false once it landed", async () => {
    const server = slowServer();
    const chain = createSaveChain("a");
    expect(chain.hasUnsaved()).toBe(false);
    chain.change("ab");
    const flush = chain.flush(server.save);
    await settle();
    expect(chain.hasUnsaved()).toBe(true);
    await server.answer();
    await flush;
    expect(chain.hasUnsaved()).toBe(false);
  });
});

test("a save that put another text in place sends that one right away", async () => {
  const chain = createSaveChain("a");
  const received: string[] = [];
  chain.change("mine");
  const saved = await chain.flush(async (value) => {
    received.push(value);
    if (value !== "mine") return true;
    chain.change("mine and theirs");
    return "again";
  });
  expect([saved, received, chain.hasUnsaved()]).toEqual([true, ["mine", "mine and theirs"], false]);

  // Also when it's back to what the server had before: that isn't there anymore.
  chain.change("typo");
  let sent = 0;
  await chain.flush(async () => {
    if (sent++ > 0) return true;
    chain.change("mine and theirs");
    return "again";
  });
  expect(sent).toBe(2);
});
