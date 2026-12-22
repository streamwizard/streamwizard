import { afterAll, describe, expect, test } from "bun:test";
import { PARK_EVERY_MS } from "@/lib/autosave";
import { installLocalStorage, removeLocalStorage } from "./__fixtures__/local-storage";
import { openPost, type Fate } from "./__fixtures__/open-post";
import { BUSY } from "./__fixtures__/post-server";

// Plays many short writing sessions with everything that can go wrong in
// between. The seed is fixed, so a failure comes back; the message says which
// session it was and what happened in it.

const SEED = 672;
const SESSIONS = 3_000;
/** Each test plays this many, so its time limit catches one that hangs and not a busy machine. */
const PER_TEST = 250;
const FIRST_SEEDS = Array.from({ length: SESSIONS / PER_TEST }, (_, round) => SEED + round * PER_TEST);
const STEPS = 18;

afterAll(removeLocalStorage);

/** The same numbers every time (mulberry32). */
function randomFrom(seed: number) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

async function playSession(seed: number, others: boolean) {
  installLocalStorage();
  const random = randomFrom(seed);
  const upTo = (most: number) => Math.floor(random() * most);
  const editor = openPost(() => upTo(random() < 0.2 ? 6_000 : 400));
  const log: string[] = [];
  let theirs: string | null = null;

  const fate = (): Fate => {
    const dice = random();
    if (dice < 0.6) return "arrives";
    if (dice < 0.75) return "answer lost";
    if (dice < 0.85) return { arrivesLate: upTo(20_000) };
    return dice < 0.95 ? "never arrives" : { answer: BUSY };
  };
  const must = (ok: boolean, what: string) => {
    if (!ok) throw new Error(`session ${seed}: ${what}\n${log.join("\n")}`);
  };
  // What the server had last from this editor: someone else may have written over it since, knowingly.
  const stored = () => editor.server.landed.at(-1) ?? "";
  const isSafe = () => stored() === editor.text() || editor.parked().includes(editor.text());
  const check = () => {
    must(editor.seen.mostAtOnce <= 1, "two saves were on their way at once");
    must(editor.typedAgo() < PARK_EVERY_MS || isSafe(), "text is neither on the server nor in the browser");
    must(theirs === null || editor.server.title() === theirs, "someone else's text was overwritten");
    must(theirs !== null || !editor.seen.conflict, "a conflict with yourself");
    const wrong = editor.status() === "saved" && theirs === null && editor.server.title() !== editor.text();
    must(!wrong, "it says Saved and it isn't");
  };

  editor.network(fate);
  for (let step = 0; step < STEPS; step++) {
    const dice = random();
    if (dice < 0.5) editor.type(`${editor.text()}${step % 10}`);
    else if (dice < 0.6) editor.type(editor.text().slice(0, -1));
    else if (dice < 0.7) void editor.saveVersion();
    else if (dice < 0.78) void editor.publish();
    else if (dice < 0.86) editor.server.someoneMovesIt();
    else if (dice < 0.92) editor.post.follow(editor.server.page());
    else if (others && theirs === null) editor.server.someoneSaves((theirs = `theirs ${step}`));
    const wait = upTo(random() < 0.2 ? 10_000 : 1_500);
    log.push(`${step}: ${dice.toFixed(2)} "${editor.text()}", then ${wait} ms`);
    // In small steps, so the checks also see the moments in between.
    for (let passed = 0; passed < wait; passed += 250) {
      await editor.pass(Math.min(250, wait - passed));
      check();
    }
  }

  const leaves = random() < 0.5;
  if (leaves) {
    log.push("leaves");
    editor.close();
    must(isSafe(), "leaving lost text");
  } else {
    log.push("the network is back");
    editor.network("arrives");
  }
  // Long enough for the slowest try, and for every save that arrives late.
  for (let second = 0; second < 90; second += 5) {
    await editor.pass(5_000);
    check();
  }
  if (leaves || theirs !== null) return must(isSafe(), "the text is gone in the end");
  must(editor.server.title() === editor.text(), "the newest text never got to the server");
  must(editor.parked().length === 0, "a copy of a saved post stayed behind");
}

describe("any writing session", () => {
  test.each(FIRST_SEEDS)("alone, from %i: nothing is lost, and there is never a conflict", async (first) => {
    for (let session = 0; session < PER_TEST; session++) await playSession(first + session, false);
  }, 30_000);

  test.each(FIRST_SEEDS)("with someone else saving too, from %i: neither text is lost", async (first) => {
    for (let session = 0; session < PER_TEST; session++) await playSession(first + session, true);
  }, 30_000);
});

test("the checks notice a broken session", async () => {
  // What this file is worth depends on this: without the text, each check has to fail.
  installLocalStorage();
  const editor = openPost();
  editor.type("gone");
  expect(editor.server.title() === editor.text() || editor.parked().includes("gone")).toBe(false);
});
