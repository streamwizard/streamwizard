import { describe, expect, test } from "bun:test";
import { createSaveChain } from "@/lib/save-chain";
import { moveWithLock, type MoveResult } from "./move";

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** A post in the database: a write with an old lock version is refused, and every write raises it. */
function post() {
  let lockVersion = 4;
  const write = async (sent: number): Promise<MoveResult> => {
    await settle();
    if (sent !== lockVersion) return { error: "Someone else changed this post.", lockVersion: null };
    lockVersion += 1;
    return { error: null, lockVersion };
  };
  return { write, someoneElseSaves: () => void (lockVersion += 1) };
}

describe("moveWithLock", () => {
  test("the next save after a move carries the version the move returned", async () => {
    const { write } = post();
    const lock = { current: 4 };
    expect((await moveWithLock(lock, write)).error).toBeNull();
    expect(lock.current).toBe(5);
    expect((await write(lock.current)).error).toBeNull();
  });

  test("a refused move keeps the version the editor had", async () => {
    const { write, someoneElseSaves } = post();
    const lock = { current: 4 };
    someoneElseSaves();
    expect((await moveWithLock(lock, write)).error).toBe("Someone else changed this post.");
    expect(lock.current).toBe(4);
  });

  test("text typed while a move is on its way saves right after it", async () => {
    const { write } = post();
    const lock = { current: 4 };
    const saved: string[] = [];
    const chain = createSaveChain("a");
    const save = async (value: string) => {
      const result = await write(lock.current);
      if (result.lockVersion === null) return false;
      lock.current = result.lockVersion;
      saved.push(value);
      return true;
    };
    const moving = chain.flushThen(save, () => moveWithLock(lock, write));
    await settle();
    chain.change("ab");
    expect(await chain.flush(save)).toBe(true);
    expect((await moving)?.error).toBeNull();
    expect(saved).toEqual(["ab"]);
  });
});
