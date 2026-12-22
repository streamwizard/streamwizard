import { afterAll, describe, expect, test } from "bun:test";
import { PARK_EVERY_MS } from "@/lib/autosave";
import type { ContentDraft } from "@/lib/cms/draft";
import { doc, guideOf, section } from "./__fixtures__/guide";
import { installLocalStorage, removeLocalStorage } from "./__fixtures__/local-storage";
import { openPost, type Fate } from "./__fixtures__/open-post";
import { BUSY } from "./__fixtures__/post-server";
import { randomFrom } from "./__fixtures__/random";

// Plays many sessions of two people writing in one guide, with everything that
// can go wrong in between. Everything anyone writes is a word of its own, so
// each one can be followed to where it ends up. The seed is fixed; a failure
// says which session it was and what happened in it.

const SEED = 692;
const SESSIONS = 800;
/** Each test plays this many, so its time limit catches one that hangs and not a busy machine. */
const PER_TEST = 100;
const FIRST_SEEDS = Array.from({ length: SESSIONS / PER_TEST }, (_, round) => SEED + round * PER_TEST);
const STEPS = 16;

afterAll(removeLocalStorage);

const wordsIn = (value: unknown) => new Set(JSON.stringify(value).match(/\b(?:my|their)\d+\b/g));

/** Adds a word somewhere, or adds, removes or moves a section. Only a removal takes words away. */
function change(draft: ContentDraft, word: string, random: () => number): ContentDraft {
  const upTo = (most: number) => Math.floor(random() * most);
  const add = (body: ContentDraft["body"]) => doc(`${/"text":"([^"]*)"/.exec(JSON.stringify(body))?.[1] ?? ""} ${word}`);
  const sections = [...draft.sections];
  const at = upTo(sections.length);
  const one = sections[at];
  const dice = random();
  if (dice < 0.2) return { ...draft, title: `${draft.title} ${word}` };
  if (dice < 0.4) return { ...draft, body: add(draft.body) };
  if (dice < 0.6 && one) sections[at] = { ...one, body: add(one.body) };
  else if (dice < 0.7 && one) sections[at] = { ...one, title: `${one.title} ${word}` };
  else if (dice < 0.8) sections.splice(at, 0, section(100 + Number(word.replace(/\D/g, "")), word));
  else if (dice < 0.88 && one) sections.splice(at, 1);
  else if (one) sections.splice(upTo(sections.length), 0, ...sections.splice(at, 1));
  return { ...draft, sections };
}

const nothingYet = () => ({ merges: 0, choices: 0, asked: 0, left: 0 });

async function playSession(seed: number, totals: ReturnType<typeof nothingYet>) {
  installLocalStorage();
  const random = randomFrom(seed);
  const upTo = (most: number) => Math.floor(random() * most);
  const editor = openPost(() => upTo(random() < 0.2 ? 6_000 : 400), guideOf());
  const log: string[] = [];
  const written = new Set<string>();
  /** Words in a section that someone removed while they were looking at them. */
  const removed = new Set<string>();
  /** Words that went because of a choice. */
  const turnedDown = new Set<string>();
  let count = 0;
  let checked = 0;

  const fate = (): Fate => {
    const dice = random();
    if (dice < 0.65) return "arrives";
    if (dice < 0.78) return "answer lost";
    if (dice < 0.86) return { arrivesLate: upTo(20_000) };
    return dice < 0.95 ? "never arrives" : { answer: BUSY };
  };
  const must = (ok: boolean, what: string) => {
    if (!ok) throw new Error(`session ${seed}: ${what}\n${log.join("\n")}`);
  };
  /** One person's change to the text in front of them. */
  const write = (who: "my" | "their") => (draft: ContentDraft) => {
    const word = `${who}${++count}`;
    const next = change(draft, word, random);
    const now = wordsIn(next);
    if (now.has(word)) written.add(word);
    for (const before of wordsIn(draft)) if (!now.has(before)) removed.add(before);
    log.push(`   ${word} ${now.has(word) ? "written" : "moved or removed"}`);
    return next;
  };

  const missing = (words: Set<string>, ...places: unknown[]) => {
    const there = wordsIn(places);
    return [...words].filter((word) => !there.has(word));
  };
  const check = () => {
    const { server, seen } = editor;
    must(seen.mostAtOnce <= 1, "two requests were on their way at once");
    for (const { mine, theirs, result, chose } of seen.merges.slice(checked)) {
      const lost = missing(wordsIn([mine, theirs]), result);
      if (chose) lost.forEach((word) => turnedDown.add(word));
      // A side turned down before stays out when they save again.
      else must(lost.every((word) => removed.has(word) || turnedDown.has(word)), `a merge lost ${lost}`);
      must(!chose || missing(new Set(lost), server.history).length === 0, `a choice lost ${lost} before the history had it`);
    }
    checked = seen.merges.length;
    // At any moment every word is somewhere it can be found again, or someone took it out.
    const places = [server.draft(), server.history, editor.parkedDrafts(), isRecent() ? editor.draft() : null];
    const gone = missing(written, places).filter((word) => !removed.has(word));
    must(gone.length === 0, `${gone} can't be found anywhere`);
    // Nothing is gone from the post itself without someone deciding that.
    const dropped = missing(written, server.draft(), editor.draft()).filter((word) => !removed.has(word) && !turnedDown.has(word));
    must(dropped.length === 0, `${dropped} went without a choice`);
  };
  const isRecent = () => editor.typedAgo() < PARK_EVERY_MS;
  /** In small steps, with a look after each one in which something can have changed. */
  const pass = async (ms: number) => {
    let recent: boolean | null = null;
    for (let passed = 0; passed < ms; passed += 250) {
      const happened = await editor.pass(Math.min(250, ms - passed));
      if (happened || recent !== isRecent()) check();
      recent = isRecent();
    }
  };

  editor.network(fate);
  for (let step = 0; step < STEPS; step++) {
    const dice = random();
    log.push(`${step}: ${dice.toFixed(2)}${editor.question() ? ", with a question open" : ""}`);
    if (editor.question() && dice > 0.6) void editor.choose(random() < 0.5 ? "mine" : "theirs");
    else if (dice < 0.45) editor.edit(write("my"));
    else if (dice < 0.65) editor.server.someoneSaves(write("their"), random() < 0.2);
    else if (dice < 0.7) void editor.saveVersion();
    else if (dice < 0.75) void editor.publish();
    else if (dice < 0.78) editor.server.someoneMovesIt();
    else if (dice < 0.81) editor.post.follow(editor.server.page());
    await pass(upTo(random() < 0.2 ? 10_000 : 1_500));
  }

  totals.asked += editor.seen.asked;
  totals.merges += editor.seen.merges.filter(({ chose }) => !chose).length;
  totals.choices += editor.seen.merges.filter(({ chose }) => chose).length;
  if (random() < 0.4) {
    totals.left += 1;
    log.push("leaves");
    editor.close();
    return pass(90_000);
  }
  log.push("the network is back");
  editor.network("arrives");
  for (let turn = 0; turn < 4; turn++) {
    await pass(70_000);
    if (editor.question()) void editor.choose(random() < 0.5 ? "mine" : "theirs");
  }
  must(editor.question() === null, "the question never went away");
  // Someone can have removed a section after the last save here: this editor hears that at its next one.
  const unsaved = missing(wordsIn(editor.draft()), editor.server.draft()).filter((word) => !removed.has(word));
  must(unsaved.length === 0, "the text on screen never got to the server");
  must(editor.status() !== "retrying" && editor.parked().length === 0, "it never settled");
  // What was turned down in a choice is in the history, for good.
  must(missing(new Set([...turnedDown].filter((word) => !removed.has(word))), editor.server.draft(), editor.server.history).length === 0, "a side that wasn't picked is gone");
}

describe("two people in one guide", () => {
  test.each(FIRST_SEEDS)("from %i: no word goes without a choice, and every other side can be found", async (first) => {
    const totals = nothingYet();
    for (let session = 0; session < PER_TEST; session++) await playSession(first + session, totals);
    // It has to have been about something.
    expect(Math.min(...Object.values(totals))).toBeGreaterThan(PER_TEST / 10);
  }, 60_000);
});
