import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import type { ContentDraft } from "@/lib/cms/draft";
import { mergeDrafts } from "@/lib/cms/editor/merge-drafts";
import { readLocalDrafts } from "@/lib/cms/editor/local-draft";
import { doc, guideOf, id, section } from "./__fixtures__/guide";
import { installLocalStorage, removeLocalStorage } from "./__fixtures__/local-storage";
import { openPost, POST } from "./__fixtures__/open-post";
import { BUSY } from "./__fixtures__/post-server";

// Two people in the same post. mergeDrafts has its own tests; here it's about
// what the editor does with it: when it asks, what is stored before anything
// is replaced, and what happens when a step fails halfway.

beforeEach(() => void installLocalStorage());
afterAll(removeLocalStorage);

const change = (change: Partial<ContentDraft>) => (draft: ContentDraft) => ({ ...draft, ...change });
const intro = (text: string) => change({ body: doc(text) });
const openGuide = (latency?: () => number) => openPost(latency, guideOf());
type Editor = ReturnType<typeof openPost>;

/** Both changed the introduction, and the editor has asked. */
async function inConflict(mine: Partial<ContentDraft> = {}, theirs: Partial<ContentDraft> = {}): Promise<Editor> {
  const editor = openGuide();
  editor.server.someoneSaves(change({ body: doc("Theirs"), ...theirs }));
  editor.edit(change({ body: doc("Mine"), ...mine }));
  await editor.pass(1_000);
  expect(editor.question()?.clashes).toEqual([{ kind: "field", field: "body" }]);
  return editor;
}
const choose = async (editor: Editor, side: "mine" | "theirs") => {
  void editor.choose(side);
  await editor.pass(1_000);
};
const kept = (editor: Editor) =>
  editor.server.history.filter(({ kind }) => kind === "conflict").map(({ draft }) => JSON.stringify(draft.body).match(/"text":"([^"]*)"/)?.[1]);

describe("changes in different places", () => {
  test("are both saved without a question", async () => {
    const editor = openGuide();
    editor.server.someoneSaves(change({ title: "Their title", sections: [section(1), section(2), section(3, "Theirs")] }));
    editor.edit(change({ body: doc("Mine"), sections: [section(1, "Mine"), section(2), section(3)] }));
    await editor.pass(1_000);
    const both = guideOf({ title: "Their title", body: doc("Mine"), sections: [section(1, "Mine"), section(2), section(3, "Theirs")] });
    expect(editor.server.draft()).toEqual(both);
    expect(editor.draft()).toEqual(both);
    expect(editor.seen.asked).toBe(0);
    expect(editor.seen.merges).toHaveLength(1);
    expect(editor.status()).toBe("saved");
    expect(editor.parked()).toEqual([]);
  });

  test("keep their version in the history, like any other takeover", async () => {
    const editor = openGuide();
    editor.server.someoneSaves(intro("Theirs"));
    editor.type("Mine");
    await editor.pass(1_000);
    expect(editor.server.history.map(({ kind, draft }) => [kind, draft.body])).toEqual([["autosave", doc("Theirs")]]);
  });

  test("have what is typed while the save is on its way in them", async () => {
    const editor = openGuide(() => 1_000);
    editor.server.someoneSaves(intro("Theirs"));
    editor.type("Mine");
    await editor.pass(1_000);
    editor.type("Mine and more");
    await editor.pass(10_000);
    expect(editor.server.draft()).toEqual(guideOf({ title: "Mine and more", body: doc("Theirs") }));
  });

  test("don't count as saved before they are, and wait in this browser until then", async () => {
    const editor = openGuide();
    editor.server.someoneSaves(intro("Theirs"));
    editor.type("Mine");
    let requests = 0;
    editor.network(() => (requests++ === 0 ? "arrives" : "never arrives"));
    await editor.pass(1_000);
    expect(editor.status()).toBe("retrying");
    expect(editor.parkedDrafts()).toEqual([guideOf({ title: "Mine", body: doc("Theirs") })]);
    // It builds on their save, so on the next visit nobody is warned about that one.
    expect(readLocalDrafts(POST)[0]!.stored.baseSavedAt).toBe("1");
    editor.network("arrives");
    await editor.pass(5_000);
    expect(editor.server.draft()).toEqual(guideOf({ title: "Mine", body: doc("Theirs") }));
  });

  test("aren't sent again when their version has all of them", async () => {
    const editor = openGuide();
    editor.server.someoneSaves(change({ title: "Same", body: doc("Theirs") }));
    editor.type("Same");
    await editor.pass(1_000);
    expect(editor.draft()).toEqual(guideOf({ title: "Same", body: doc("Theirs") }));
    expect(editor.status()).toBe("saved");
    expect(editor.seen.sentAt).toHaveLength(1);
    expect(editor.parked()).toEqual([]);
  });

  test("don't lose a version that was asked for", async () => {
    const editor = openGuide();
    editor.server.someoneSaves(intro("Theirs"));
    editor.type("Mine");
    const version = editor.saveVersion();
    await editor.pass(1_000);
    expect(await version).toBe(true);
    expect(editor.server.history.at(-1)).toEqual({ kind: "manual", draft: guideOf({ title: "Mine", body: doc("Theirs") }) });
  });

  test("of someone who saves all the time wait a moment instead of going round", async () => {
    const editor = openGuide(() => 0);
    let saves = 0;
    editor.type("Mine");
    editor.network(() => (editor.server.someoneSaves(intro(`Theirs ${saves++}`)), "arrives"));
    await editor.pass(1_000);
    expect(editor.status()).toBe("retrying");
    expect(saves).toBeLessThan(10);
    editor.network("arrives");
    await editor.pass(60_000);
    expect(editor.server.draft()).toEqual(guideOf({ title: "Mine", body: doc(`Theirs ${saves - 1}`) }));
  });

  test("stop a publish: nobody has read that text yet", async () => {
    const editor = openGuide();
    editor.server.someoneSaves(intro("Theirs"));
    editor.type("Mine");
    const publishing = editor.publish();
    await editor.pass(1_000);
    expect(await publishing).toEqual({ error: "Sam's changes were just added. Check them, then try again.", lockVersion: null });
    const again = editor.publish();
    await editor.pass(1_000);
    expect((await again)?.error).toBeNull();
  });

  test("after a publish of theirs still save, and the next publish goes through", async () => {
    const editor = openGuide();
    editor.server.someoneSaves(intro("Theirs"));
    editor.server.someoneMovesIt();
    editor.type("Mine");
    await editor.pass(1_000);
    const publishing = editor.publish();
    await editor.pass(1_000);
    expect((await publishing)?.error).toBeNull();
  });
});

describe("the same place", () => {
  test("nothing is sent until someone chose, and the text stays in this browser", async () => {
    const editor = await inConflict();
    expect(editor.seen.sentAt).toHaveLength(1);
    expect(editor.question()?.kept).toBe(true);
    editor.edit(intro("Mine, longer"));
    await editor.pass(300_000);
    expect(editor.seen.sentAt).toHaveLength(1);
    expect(editor.server.draft().body).toEqual(doc("Theirs"));
    expect(editor.parkedDrafts()[0]!.body).toEqual(doc("Mine, longer"));
  });

  for (const [side, text] of [["mine", "Mine"], ["theirs", "Theirs"]] as const)
    test(`choosing ${side} keeps both in the history, with everything that didn't clash`, async () => {
      const editor = await inConflict({ title: "My title" }, { summary: "Their summary" });
      await choose(editor, side);
      const result = guideOf({ title: "My title", summary: "Their summary", body: doc(text) });
      expect(editor.draft()).toEqual(result);
      expect(editor.server.draft()).toEqual(result);
      expect(kept(editor)).toEqual(["Theirs", "Mine"]);
      expect(editor.server.history).toHaveLength(2);
      expect(editor.question()).toBeNull();
      expect(editor.status()).toBe("saved");
      expect(editor.parked()).toEqual([]);
    });

  test("typing goes on as before after a choice", async () => {
    const editor = await inConflict();
    await choose(editor, "mine");
    editor.edit(intro("Mine and more"));
    await editor.pass(1_000);
    expect(editor.server.draft().body).toEqual(doc("Mine and more"));
    expect(editor.seen.asked).toBe(1);
  });

  test("a side that can't be kept changes nothing", async () => {
    for (const fate of [{ answer: BUSY }, "never arrives"] as const) {
      const editor = await inConflict();
      editor.network(fate);
      await choose(editor, "theirs");
      expect(editor.draft().body).toEqual(doc("Mine"));
      expect(editor.server.draft().body).toEqual(doc("Theirs"));
      expect(editor.server.history).toEqual([]);
      expect(editor.question()).not.toBeNull();
      expect(editor.parkedDrafts()[0]!.body).toEqual(doc("Mine"));
      editor.network("arrives");
      await choose(editor, "theirs");
      expect(editor.server.draft().body).toEqual(doc("Theirs"));
      expect(kept(editor)).toEqual(["Theirs", "Mine"]);
    }
  });

  test("keeping both when the answer got lost doesn't keep them twice", async () => {
    const editor = await inConflict();
    editor.network("answer lost");
    await choose(editor, "mine");
    expect(editor.question()).not.toBeNull();
    editor.network("arrives");
    await choose(editor, "mine");
    expect(kept(editor)).toEqual(["Theirs", "Mine"]);
    expect(editor.server.draft().body).toEqual(doc("Mine"));
  });

  test("they save again while the question is open: it asks again, and stores nothing yet", async () => {
    const editor = await inConflict();
    editor.server.someoneSaves(intro("Theirs, newer"));
    await choose(editor, "mine");
    expect(editor.seen.asked).toBe(2);
    expect(editor.question()?.theirs.draft.body).toEqual(doc("Theirs, newer"));
    expect(editor.server.draft().body).toEqual(doc("Theirs, newer"));
    expect(editor.server.history).toEqual([]);
    await choose(editor, "mine");
    expect(editor.server.draft().body).toEqual(doc("Mine"));
    expect(kept(editor)).toEqual(["Theirs, newer", "Mine"]);
  });

  test("they save again right after both were kept: it asks again", async () => {
    const editor = await inConflict();
    let requests = 0;
    editor.network(() => {
      if (requests++ === 1) editor.server.someoneSaves(intro("Theirs, newer"));
      return "arrives";
    });
    await choose(editor, "mine");
    expect(editor.server.draft().body).toEqual(doc("Theirs, newer"));
    expect(editor.question()?.theirs.draft.body).toEqual(doc("Theirs, newer"));
    await choose(editor, "mine");
    expect(editor.server.draft().body).toEqual(doc("Mine"));
    expect(kept(editor)).toEqual(["Theirs", "Mine", "Theirs, newer"]);
  });

  test("they took their change back meanwhile: there is nothing left to choose", async () => {
    const editor = await inConflict();
    editor.server.someoneSaves(change({ body: doc("Introduction"), summary: "Theirs" }));
    await choose(editor, "theirs");
    expect(editor.server.draft()).toEqual(guideOf({ body: doc("Mine"), summary: "Theirs" }));
    expect(editor.question()).toBeNull();
  });

  test("text typed since that clashes too is asked about first", async () => {
    const editor = await inConflict({}, { summary: "Their summary" });
    editor.edit(change({ summary: "My summary" }));
    await choose(editor, "theirs");
    expect(editor.draft().summary).toBe("My summary");
    expect(editor.server.history).toEqual([]);
    expect(editor.question()?.clashes).toEqual([
      { kind: "field", field: "summary" },
      { kind: "field", field: "body" },
    ]);
  });

  test("the last words typed before their side takes over are kept too", async () => {
    const editor = await inConflict();
    void editor.choose("theirs");
    await editor.pass(50);
    editor.edit(intro("Mine, last words"));
    await editor.pass(1_000);
    expect(editor.draft().body).toEqual(doc("Theirs"));
    expect(kept(editor)).toEqual(["Theirs", "Mine", "Mine, last words"]);
  });

  test("a save after the choice that gets no answer still has nothing more to keep", async () => {
    const editor = await inConflict();
    let requests = 0;
    editor.network(() => (requests++ === 1 ? "answer lost" : "arrives"));
    await choose(editor, "mine");
    await editor.pass(5_000);
    expect(editor.status()).toBe("saved");
    expect(editor.server.history).toHaveLength(2);
  });

  test("a version asked for after a choice that didn't get through is a second save", async () => {
    const editor = await inConflict();
    let requests = 0;
    editor.network(() => (requests++ === 1 ? "never arrives" : "arrives"));
    void editor.choose("mine");
    await editor.pass(300);
    void editor.saveVersion();
    await editor.pass(1_000);
    expect(editor.server.history.map(({ kind }) => kind)).toEqual(["conflict", "conflict", "manual"]);
  });

  test("the browser that closes keeps the text, and nothing of theirs changes", async () => {
    const editor = await inConflict();
    editor.close();
    await editor.pass(300_000);
    expect(editor.server.draft().body).toEqual(doc("Theirs"));
    expect(editor.parkedDrafts()[0]!.body).toEqual(doc("Mine"));
    // Still based on what was there before: the next visit says the post was saved since.
    expect(readLocalDrafts(POST)[0]!.stored.baseSavedAt).toBeNull();
  });

  test("says so when this browser can't keep the text", async () => {
    installLocalStorage(() => {
      throw new Error("full");
    });
    const editor = await inConflict();
    expect(editor.question()?.kept).toBe(false);
  });

  test("a post that went to the trash refuses the choice, and the text stays", async () => {
    const editor = await inConflict();
    editor.network({ answer: { ...BUSY, error: "That post doesn't exist anymore, or it's in the trash.", final: true } });
    await choose(editor, "mine");
    expect(editor.seen.notKept).toEqual(["That post doesn't exist anymore, or it's in the trash."]);
    expect(editor.parkedDrafts()[0]!.body).toEqual(doc("Mine"));
  });

  test("a section they removed while I wrote in it comes back with my side", async () => {
    const editor = openGuide();
    editor.server.someoneSaves(change({ sections: [section(1), section(3)] }));
    editor.edit(change({ sections: [section(1), section(2, "Mine"), section(3)] }));
    await editor.pass(1_000);
    expect(editor.question()?.clashes).toEqual([{ kind: "section", id: id(2), title: "Section 2", how: "removed by them" }]);
    await choose(editor, "mine");
    expect(editor.server.draft().sections).toEqual([section(1), section(2, "Mine"), section(3)]);
  });
});

describe("a save of mine without an answer, and then someone else's", () => {
  test("isn't asked about when they built on it", async () => {
    const editor = openGuide();
    editor.network("answer lost");
    editor.edit(intro("Mine"));
    await editor.pass(1_000);
    editor.network("arrives");
    editor.server.someoneSaves(change({ title: "Theirs" }));
    editor.edit(intro("Mine and more"));
    await editor.pass(5_000);
    expect(editor.seen.asked).toBe(0);
    expect(editor.server.draft()).toEqual(guideOf({ title: "Theirs", body: doc("Mine and more") }));
  });

  test("taken back while it was refused is no change of mine", async () => {
    const editor = openGuide();
    editor.server.someoneSaves(intro("Theirs"));
    editor.edit(intro("Typo"));
    await editor.pass(850);
    editor.edit(intro("Introduction"));
    await editor.pass(1_000);
    expect(editor.seen.asked).toBe(0);
    expect(editor.server.draft().body).toEqual(doc("Theirs"));
  });
});

test("a server that can't say what they saved is asked again later", async () => {
  const editor = openGuide();
  editor.server.someoneSaves(intro("Theirs"));
  editor.network({ answer: { ...BUSY, conflict: true, final: true } });
  editor.type("Mine");
  await editor.pass(1_000);
  expect([editor.status(), editor.seen.asked]).toEqual(["retrying", 0]);
  editor.network("arrives");
  await editor.pass(5_000);
  expect(editor.server.draft()).toEqual(guideOf({ title: "Mine", body: doc("Theirs") }));
});

test("what the question shows follows the text on screen", async () => {
  const editor = await inConflict();
  const sides = editor.question()!.sides(guideOf({ title: "Typed since", body: doc("Mine, longer") }));
  const theirs = editor.server.draft();
  expect(sides).toEqual(mergeDrafts({ type: "guide", base: guideOf(), sent: [], mine: guideOf({ title: "Typed since", body: doc("Mine, longer") }), theirs }));
  expect(sides.mine).toMatchObject({ title: "Typed since", body: doc("Mine, longer") });
  expect(sides.theirs).toMatchObject({ title: "Typed since", body: doc("Theirs") });
});
