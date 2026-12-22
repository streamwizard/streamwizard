import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { PARK_EVERY_MS, RETRY_DELAYS_MS } from "@/lib/autosave";
import { createLocalCopy } from "@/lib/cms/editor/local-copy";
import { readLocalDrafts } from "@/lib/cms/editor/local-draft";
import { createPostSaves, type PostPage } from "@/lib/cms/editor/post-saves";
import { installLocalStorage, removeLocalStorage } from "./__fixtures__/local-storage";
import { openPost, POST } from "./__fixtures__/open-post";
import { BUSY, draftOf, postServer, REFUSED } from "./__fixtures__/post-server";

beforeEach(() => void installLocalStorage());
afterAll(removeLocalStorage);

describe("a save without an answer", () => {
  test("that landed is no conflict, also when typing went on", async () => {
    const editor = openPost();
    editor.network("answer lost");
    editor.type("one");
    await editor.pass(1_000);
    expect(editor.status()).toBe("retrying");
    editor.network("arrives");
    editor.type("one two");
    await editor.pass(1_000);
    expect(editor.server.landed).toEqual(["one", "one two"]);
    expect(editor.seen.conflict).toBe(false);
    expect(editor.status()).toBe("saved");
    expect(editor.parked()).toEqual([]);
  });

  test("is sent again when the typing in it was taken back", async () => {
    const editor = openPost();
    editor.network("answer lost");
    editor.type("typo");
    await editor.pass(1_000);
    editor.network("arrives");
    editor.type("");
    await editor.pass(1_000);
    expect(editor.server.title()).toBe("");
    expect(editor.status()).toBe("saved");
  });

  test("never replaces newer text when it arrives late", async () => {
    const editor = openPost();
    editor.network({ arrivesLate: 60_000 });
    editor.type("old");
    await editor.pass(1_000);
    editor.network("arrives");
    editor.type("new");
    await editor.pass(120_000);
    expect(editor.server.landed).toEqual(["new"]);
  });

  test("followed by someone else's save is a conflict", async () => {
    const editor = openPost();
    editor.network("answer lost");
    editor.type("mine");
    await editor.pass(1_000);
    editor.network("arrives");
    editor.server.someoneSaves("theirs");
    await editor.pass(5_000);
    expect(editor.seen.conflict).toBe(true);
    expect(editor.server.title()).toBe("theirs");
    expect(editor.parked()).toEqual(["mine"]);
  });
});

describe("trying again", () => {
  test("goes on by itself with longer waits, and saves the newest text when the server is back", async () => {
    const editor = openPost(() => 0);
    editor.network({ answer: BUSY });
    editor.type("a");
    await editor.pass(800 + 2_000 + 5_000 + 15_000 + 30_000 + 60_000 + 60_000);
    const gaps = editor.seen.sentAt.slice(1).map((at, index) => at - editor.seen.sentAt[index]!);
    expect(gaps).toEqual([...RETRY_DELAYS_MS, 60_000]);
    expect(editor.status()).toBe("retrying");
    expect(editor.parked()).toEqual(["a"]);

    editor.network("arrives");
    await editor.pass(60_000);
    expect(editor.server.title()).toBe("a");
    expect(editor.status()).toBe("saved");
    expect(editor.parked()).toEqual([]);

    // The next outage starts with a short wait again.
    editor.network("never arrives");
    editor.type("ab");
    await editor.pass(800);
    editor.network("arrives");
    await editor.pass(2_000);
    expect(editor.server.title()).toBe("ab");
  });

  test("a known no waits for the next edit", async () => {
    const editor = openPost();
    editor.network({ answer: REFUSED });
    editor.type("too long");
    await editor.pass(300_000);
    expect(editor.seen.sentAt).toHaveLength(1);
    expect(editor.status()).toBe("error");
    expect(editor.parked()).toEqual(["too long"]);
    editor.network("arrives");
    editor.type("fine");
    await editor.pass(1_000);
    expect(editor.server.title()).toBe("fine");
  });
});

describe("publishing and the like", () => {
  test("goes out after the save, and typing meanwhile is saved after it", async () => {
    const editor = openPost();
    editor.type("one");
    const publishing = editor.publish();
    await editor.pass(150);
    editor.type("one two");
    await editor.pass(1_000);
    expect(await publishing).toEqual({ error: null, lockVersion: 2 });
    expect(editor.server.landed).toEqual(["one", "one two"]);
    expect(editor.seen.conflict).toBe(false);
  });

  test("doesn't say Saving when the typing was taken back", async () => {
    const editor = openPost();
    editor.type("one");
    editor.type("");
    void editor.publish();
    await editor.pass(50);
    expect(editor.status()).toBe("saved");
  });

  test("doesn't happen when the text couldn't be saved", async () => {
    const editor = openPost();
    editor.network("never arrives");
    editor.type("one");
    const publishing = editor.publish();
    await editor.pass(200);
    expect(await publishing).toBeNull();
    expect(editor.server.page().lockVersion).toBe(0);
  });

  test("by someone else while you type is no conflict, and publishing after it works", async () => {
    const editor = openPost();
    editor.type("one");
    await editor.pass(1_000);
    expect(editor.seen.moved).toBe(0);
    editor.server.someoneMovesIt();
    editor.type("one two");
    await editor.pass(1_000);
    expect(editor.server.title()).toBe("one two");
    expect(editor.seen).toMatchObject({ conflict: false, moved: 1 });
    const publishing = editor.publish();
    await editor.pass(200);
    expect((await publishing)?.error).toBeNull();
  });
});

describe("a refreshed page", () => {
  const publishAfter = async (
    change: (server: ReturnType<typeof postServer>) => void,
    page?: PostPage,
  ) => {
    const editor = openPost();
    editor.type("one");
    await editor.pass(1_000);
    change(editor.server);
    editor.post.follow(page ?? editor.server.page());
    const publishing = editor.publish();
    await editor.pass(200);
    return (await publishing)?.error ?? null;
  };

  test("lets the editor follow a post that was only moved", async () => {
    expect(await publishAfter((server) => server.someoneMovesIt())).toBeNull();
  });
  test("keeps someone else's text a conflict", async () => {
    expect(await publishAfter((server) => server.someoneSaves("theirs"))).toBe("Someone else changed this post.");
  });
  test("is ignored when it is older than the editor's own last save", async () => {
    expect(await publishAfter(() => {}, { lockVersion: 0, contentVersion: 0, inTrash: false })).toBeNull();
    expect(await publishAfter(() => {}, { lockVersion: 0, contentVersion: 1, inTrash: false })).toBeNull();
  });
});

describe("the version the preview is compared with", () => {
  const newest = (editor: ReturnType<typeof openPost>) => editor.server.page().lockVersion;

  test("is the server's after a save, a publish and a refreshed page", async () => {
    const editor = openPost();
    editor.type("one");
    await editor.pass(1_000);
    expect([editor.seen.version, newest(editor)]).toEqual([1, 1]);

    void editor.publish();
    await editor.pass(200);
    expect([editor.seen.version, newest(editor)]).toEqual([2, 2]);

    editor.server.someoneMovesIt();
    editor.post.follow(editor.server.page());
    expect([editor.seen.version, newest(editor)]).toEqual([3, 3]);
  });

  test("is the server's after a save that landed without an answer", async () => {
    const editor = openPost();
    editor.network("answer lost");
    editor.type("one");
    await editor.pass(1_000);
    expect(editor.seen.version).toBe(0);
    editor.network("arrives");
    await editor.pass(5_000);
    expect([editor.seen.version, newest(editor)]).toEqual([2, 2]);
  });

  test("is the server's after a merge, and after either side of a conflict", async () => {
    const merged = openPost();
    merged.server.someoneSaves((draft) => ({ ...draft, summary: "theirs" }));
    merged.type("mine");
    await merged.pass(1_000);
    expect(merged.seen.version).toBe(newest(merged));

    // Using theirs as it is needs no save of its own.
    for (const [side, saves] of [["mine", 1], ["theirs", 0]] as const) {
      const editor = openPost();
      editor.server.someoneSaves("theirs");
      editor.type("mine");
      await editor.pass(1_000);
      expect(editor.seen.version).toBeLessThan(newest(editor));
      void editor.choose(side);
      await editor.pass(1_000);
      expect(editor.server.landed).toHaveLength(saves);
      expect([editor.seen.version, newest(editor)]).toEqual([1 + saves, 1 + saves]);
    }
  });
});

describe("someone else's text", () => {
  test("stops the saving, and what you type after it stays in this browser", async () => {
    const editor = openPost();
    editor.server.someoneSaves("theirs");
    editor.type("mine");
    await editor.pass(1_000);
    editor.type("mine too");
    await editor.pass(300_000);
    expect(editor.seen).toMatchObject({ conflict: true, sentAt: [800] });
    expect(editor.server.title()).toBe("theirs");
    expect(editor.parked()).toEqual(["mine too"]);
  });
});

describe("the copy in this browser", () => {
  test("is there before the save goes out, and while someone types without a pause", async () => {
    const editor = openPost();
    editor.type("one");
    await editor.pass(801);
    expect(editor.parked()).toEqual(["one"]);
    await editor.pass(1_000);
    for (let letters = 1; letters <= 6; letters++) {
      editor.type("x".repeat(letters));
      await editor.pass(400);
    }
    expect(editor.server.title()).toBe("one");
    expect(editor.parked()[0]?.length).toBeGreaterThanOrEqual(3);
  });

  test("of newer text stays when an older save lands", async () => {
    const editor = openPost(() => 1_500);
    editor.type("one");
    void editor.saveVersion();
    await editor.pass(100);
    for (const text of ["one t", "one tw", "one two"]) {
      editor.type(text);
      await editor.pass(500);
    }
    expect(editor.server.title()).toBe("one");
    expect(editor.parked()).toEqual(["one two"]);
    expect(editor.status()).toBe("saving");
  });

  test("goes when the typing is taken back before a save", async () => {
    const editor = openPost();
    for (const text of ["a", "ab", "abc", ""]) {
      editor.type(text);
      await editor.pass(500);
    }
    await editor.pass(1_000);
    expect(editor.seen.sentAt).toEqual([]);
    expect(editor.parked()).toEqual([]);
  });
});

describe("leaving", () => {
  test("during a save sends the rest after it", async () => {
    const editor = openPost(() => 2_000);
    editor.type("one");
    await editor.pass(1_000);
    editor.type("one two");
    editor.close();
    expect(editor.parked()).toEqual(["one two"]);
    await editor.pass(10_000);
    expect(editor.server.landed).toEqual(["one", "one two"]);
    expect(editor.seen.mostAtOnce).toBe(1);
    expect(editor.parked()).toEqual([]);
  });

  test("sends text that was taken back while it was on its way", async () => {
    const editor = openPost(() => 2_000);
    editor.type("one");
    await editor.pass(3_000);
    editor.type("one!");
    void editor.saveVersion();
    await editor.pass(100);
    editor.type("one");
    editor.close();
    expect(editor.parked()).toEqual(["one"]);
    await editor.pass(10_000);
    expect(editor.server.landed).toEqual(["one", "one!", "one"]);
    expect(editor.parked()).toEqual([]);
  });

  test("during an outage tries once more, and leaves the text in this browser", async () => {
    const editor = openPost();
    editor.network("never arrives");
    editor.type("one");
    await editor.pass(1_000);
    editor.close();
    await editor.pass(300_000);
    expect(editor.seen.sentAt).toHaveLength(2);
    expect(editor.parked()).toEqual(["one"]);
  });

  test("a post that went to the trash sends nothing", async () => {
    const editor = openPost();
    editor.type("one");
    editor.post.close();
    editor.close();
    await editor.pass(1_000);
    expect(editor.seen).toMatchObject({ sentAt: [], conflict: false });
    expect(editor.parked()).toEqual(["one"]);
  });
});

describe("a post someone else moved to the trash", () => {
  test("is tried once, and the text stays in this browser", async () => {
    const editor = openPost();
    editor.server.trash();
    editor.type("one");
    await editor.pass(1_000);
    editor.type("one two");
    await editor.pass(300_000);
    expect(editor.seen).toMatchObject({ locked: ["trash"], conflict: false });
    expect(editor.seen.sentAt).toHaveLength(1);
    expect([editor.text(), editor.parked()]).toEqual(["one two", ["one two"]]);
  });

  test("is saved again once a page says that it is back, and no sooner", async () => {
    const editor = openPost();
    const before = editor.server.page();
    editor.server.trash();
    editor.type("one");
    await editor.pass(1_000);
    // From before the trash, then from while it was in it.
    for (const page of [before, editor.server.page()]) {
      editor.post.follow(page);
      await editor.flush();
    }
    expect(editor.seen.sentAt).toHaveLength(1);
    editor.server.untrash();
    editor.post.follow(editor.server.page());
    void editor.flush();
    await editor.pass(1_000);
    expect(editor.seen.locked).toEqual(["trash", null]);
    expect([editor.server.title(), editor.parked()]).toEqual(["one", []]);
  });

  test("comes back to what others changed in between, like after any save of theirs", async () => {
    const editor = openPost();
    editor.server.trash();
    editor.type("Mine");
    await editor.pass(1_000);
    editor.server.untrash();
    editor.server.someoneSaves((draft) => ({ ...draft, summary: "Theirs" }));
    editor.post.follow(editor.server.page());
    void editor.flush();
    await editor.pass(1_000);
    expect(editor.server.draft()).toMatchObject({ title: "Mine", summary: "Theirs" });
  });

  test("during a conflict keeps the question for when it is back", async () => {
    const editor = openPost();
    editor.server.someoneSaves("Theirs");
    editor.type("Mine");
    await editor.pass(1_000);
    editor.server.trash();
    void editor.choose("mine");
    await editor.pass(1_000);
    expect([editor.seen.locked, editor.server.title(), editor.text()]).toEqual([["trash"], "Theirs", "Mine"]);
    editor.server.untrash();
    editor.post.follow(editor.server.page());
    void editor.choose("mine");
    await editor.pass(1_000);
    expect(editor.server.title()).toBe("Mine");
    expect(editor.server.versions()).toEqual(["conflict Theirs", "conflict Mine"]);
  });
});

test("text made with a newer editor stays locked, whatever the page says", async () => {
  const editor = openPost();
  editor.network({ answer: { ...REFUSED, locked: "newer" } });
  editor.type("one");
  await editor.pass(1_000);
  editor.network("arrives");
  editor.server.someoneMovesIt();
  editor.post.follow(editor.server.page());
  void editor.flush();
  await editor.pass(10_000);
  expect(editor.seen.locked).toEqual(["newer"]);
  expect([editor.seen.sentAt.length, editor.server.title(), editor.parked()]).toEqual([1, "", ["one"]]);
});

describe("busy servers aren't a reason to lock", () => {
  test.each(["never arrives", "answer lost", { answer: BUSY }, { answer: REFUSED }] as const)("%j", async (fate) => {
    const editor = openPost();
    editor.network(fate);
    editor.type("one");
    await editor.pass(120_000);
    expect(editor.seen.locked).toEqual([]);
  });
});

describe("a restored copy", () => {
  test("keeps the version it replaces, and a version asked for right away comes after it", async () => {
    const server = postServer();
    createLocalCopy(POST, null).keep(draftOf("from the browser"), 0);
    const copy = createLocalCopy(POST, null);
    copy.restore(readLocalDrafts(POST)[0]!);
    const post = createPostSaves({
      type: "blog",
      draft: draftOf(""),
      opened: server.page(),
      copy,
      newest: () => draftOf("from the browser"),
      send: async (request) => server.save(request),
      keepBoth: async (request) => server.keepBoth(request),
      onMerged: () => {},
      onNotKept: () => {},
      onSaved: () => {},
      onConflict: () => {},
      onVersion: () => {},
      onRefused: () => {},
      onLocked: () => {},
    });
    expect(await post.save(draftOf("from the browser"), "manual", true)).toBe(true);
    expect(server.versions()).toEqual(["restore ", "manual from the browser"]);
    expect(PARK_EVERY_MS).toBeLessThanOrEqual(1_000);
  });
});
