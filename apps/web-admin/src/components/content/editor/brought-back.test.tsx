import { afterAll, afterEach, beforeEach, expect, mock, setSystemTime, spyOn, test } from "bun:test";
import type { Doc } from "@repo/cms";
import type { Editor } from "@tiptap/core";
import { act, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import type { ContentDraft, ContentType, DraftSection } from "@/lib/cms/draft";
import { fieldPart, sectionPart, type Part } from "@/lib/cms/editor/bring-back";
import { leaveForEditor, takeHandoff } from "@/lib/cms/editor/handoff";
import { createLocalCopy } from "@/lib/cms/editor/local-copy";
import { installDom } from "@/lib/test-dom";

// A part of an older version that arrives in an open editor, with the queue
// its saves go through and real text editors. The page around them is a stand-in.

const dom = await installDom();
const POST = "post";

const realNavigation = await import("next/navigation");
const router = { refresh: () => {}, push: () => {} };
mock.module("next/navigation", () => ({ ...realNavigation, useRouter: () => router }));

const { draftOf, postServer } = await import("@/lib/cms/editor/__fixtures__/post-server");
const actions = await import("@/actions/cms/content");
let server = postServer();
let fails = false;
/** What was stored, in order. */
let stored: { kind: string; draft: ContentDraft }[] = [];
spyOn(actions, "saveDraftAction").mockImplementation(async (request) => {
  if (fails) throw new TypeError("Failed to fetch");
  stored.push({ kind: request.kind, draft: request.draft as ContentDraft });
  return server.save(request);
});

let toasts: string[] = [];
let undo: (() => void) | null = null;
for (const kind of ["success", "error", "warning"] as const)
  spyOn(toast, kind).mockImplementation((message, options) => {
    toasts.push(String(message));
    if (kind === "success") undo = (options?.action as unknown as { onClick: () => void }).onClick;
    return 1;
  });
spyOn(toast, "dismiss").mockImplementation((id) => id ?? 1);

const { Editor: TextEditor } = await import("@tiptap/core");
const { cmsExtensions } = await import("./blocks/extensions");
const { BroughtBack } = await import("./brought-back");
const { EditorWorkspace, useEditorWorkspace } = await import("./editor-workspace");
const { usePostSaves } = await import("@/hooks/use-post-saves");
const { useNewestState } = await import("@/hooks/use-newest-state");

const doc = (text: string): Doc => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});
const section = (id: string, text = id): DraftSection => ({
  id,
  title: `Title ${id}`,
  anchor: `link-${id}`,
  body: doc(text),
});

const texts = new Map<string, Editor>();
function Text({
  id,
  index,
  initial,
  onChange,
}: {
  id: string;
  index?: number;
  initial: Doc;
  onChange: (body: Doc) => void;
}) {
  const register = useEditorWorkspace()!.register;
  const change = useRef(onChange);
  useEffect(() => {
    change.current = onChange;
  });
  const [editor] = useState(
    () =>
      new TextEditor({
        element: document.createElement("div"),
        extensions: cmsExtensions(""),
        content: initial,
      }),
  );
  useEffect(() => {
    texts.set(id, editor);
    editor.on("update", () => change.current(structuredClone(editor.getJSON()) as Doc));
    return register({ id, label: id, section: index, editor, blocks: [], open: () => {} });
  }, [editor, id, index, register]);
  return null;
}

let draft: ContentDraft;
let write: (change: Partial<ContentDraft>) => void;
/** Answers the question about unsaved text with this text. */
let decide: (change: Partial<ContentDraft>) => void;
interface PageProps {
  initial: ContentDraft;
  type?: ContentType;
  waiting?: boolean;
  readOnly?: boolean;
}
function Page({ initial, type = "blog", waiting = false, readOnly = false }: PageProps) {
  const [asking, setAsking] = useState(waiting);
  const [current, setDraft, newest] = useNewestState(initial);
  const [copy] = useState(() => createLocalCopy(POST, null));
  const saving = usePostSaves({
    id: POST,
    type,
    draft: current,
    newest,
    show: setDraft,
    page: PAGE,
    copy,
    readOnly,
    onLocked: () => {},
    onLeftOut: () => {},
  });
  useEffect(() => {
    draft = current;
    write = (change) => setDraft((now) => ({ ...now, ...change }));
    decide = (change) => {
      write(change);
      setAsking(false);
    };
  });
  return (
    <EditorWorkspace linkTargets={[]} siteUrl={null}>
      <input aria-label="Title" />
      <Text id="body" initial={initial.body} onChange={(body) => setDraft((now) => ({ ...now, body }))} />
      {current.sections.map((one, index) => (
        <Text
          key={one.id}
          id={one.id}
          index={index}
          initial={one.body}
          onChange={(body) =>
            setDraft((now) => ({ ...now, sections: now.sections.map((s) => (s.id === one.id ? { ...s, body } : s)) }))
          }
        />
      ))}
      <BroughtBack
        contentId={POST}
        type={type}
        draft={current}
        setDraft={setDraft}
        copy={copy}
        flushThen={saving.flushThen}
        waiting={asking}
        readOnly={readOnly}
        addImages={() => {}}
      />
    </EditorWorkspace>
  );
}
const PAGE = { lockVersion: 0, contentVersion: 0, inTrash: false };

const NOW = { ...draftOf("New title"), body: doc("New text") };
const OLD = { ...draftOf("Old title"), body: doc("Old text") };
const leave = (part: Part | null, label = "Body", versionOf: string | null = "2026-05-12T10:00:00Z") =>
  leaveForEditor(POST, { kind: "part", part: part!, label, versionOf, images: {} });
const open = (props: Partial<PageProps> = {}) => dom.render(<Page initial={NOW} {...props} />);
const settle = (ms = 0) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));
const saved = () => settle(900);
const textOf = (id: string) => texts.get(id)!.getText();
const plain = (body: Doc) => JSON.stringify(body).match(/"text":"([^"]*)"/)?.[1];
const ctrlZ = () =>
  act(async () => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "z", ctrlKey: true }));
  });

beforeEach(() => {
  setSystemTime();
  server = postServer();
  fails = false;
  stored = [];
  toasts = [];
  undo = null;
  texts.clear();
  window.localStorage.clear();
  takeHandoff(POST, "part");
});
afterEach(dom.unmount);
afterAll(async () => {
  mock.restore();
  mock.module("next/navigation", () => realNavigation);
  await dom.restore();
});

test("the body comes back as an edit of its own, and its save keeps what it replaces", async () => {
  leave(fieldPart(OLD, "body"));
  await open();
  expect([textOf("body"), plain(draft.body), draft.title]).toEqual(["Old text", "Old text", "New title"]);
  expect(toasts).toHaveLength(1);
  expect(toasts[0]).toMatch(/^Body brought back from 12 May.*\.$/);
  await saved();
  expect(stored.map(({ kind, draft: sent }) => [kind, plain(sent.body)])).toEqual([["restore", "Old text"]]);
});

test("the editor's own undo takes the text back", async () => {
  leave(fieldPart(OLD, "body"));
  await open();
  await act(async () => void texts.get("body")!.commands.undo());
  expect([textOf("body"), plain(draft.body)]).toEqual(["New text", "New text"]);
});

test("a setting comes back alone, from the site, and Undo and Ctrl+Z put it back", async () => {
  leave(fieldPart(OLD, "title"), "Title", null);
  await open();
  expect([draft.title, textOf("body"), toasts[0]]).toEqual([
    "Old title",
    "New text",
    "Title brought back from the site.",
  ]);
  await act(async () => undo!());
  expect(draft.title).toBe("New title");
  // Undone once: another Ctrl+Z has nothing left to do.
  await act(async () => write({ title: "Typed" }));
  await ctrlZ();
  expect(draft.title).toBe("Typed");
});

test("Ctrl+Z undoes a setting, but not while someone is in a text field", async () => {
  leave(fieldPart(OLD, "title"), "Title");
  await open();
  const field = document.querySelector("input")!;
  field.focus();
  await ctrlZ();
  expect(draft.title).toBe("Old title");
  field.blur();
  await ctrlZ();
  expect(draft.title).toBe("New title");
});

test("Undo later keeps what was typed since in the history", async () => {
  leave(fieldPart(OLD, "body"));
  await open();
  await act(async () => void texts.get("body")!.commands.insertContentAt(1, "Typed "));
  await act(async () => undo!());
  await saved();
  expect(textOf("body")).toBe("New text");
  expect(stored.map(({ kind, draft: sent }) => [kind, plain(sent.body)])).toEqual([
    ["restore", "Typed Old text"],
    ["restore", "New text"],
  ]);
  // Ctrl+Z after Undo takes one step back, not the typing with it.
  await act(async () => void texts.get("body")!.commands.undo());
  expect(textOf("body")).toBe("Typed Old text");
});

test("unsaved text from this browser is decided on first, saved, and only then replaced", async () => {
  leave(fieldPart(OLD, "title"), "Title");
  await open({ waiting: true });
  expect(draft.title).toBe("New title");
  // Picking a copy closes the question and puts its text in the draft in one go.
  await act(async () => decide({ title: "Never saved" }));
  expect(draft.title).toBe("Old title");
  await saved();
  expect(server.landed).toEqual(["Never saved", "Old title"]);
  expect(server.versions()).toEqual(["restore Never saved"]);
});

test("nothing comes back while the last changes can't be saved", async () => {
  leave(fieldPart(OLD, "title"), "Title");
  await open({ waiting: true });
  fails = true;
  await act(async () => decide({ title: "Only here" }));
  expect([draft.title, toasts.at(-1)]).toEqual([
    "Only here",
    "Couldn't save your last changes, so nothing was brought back.",
  ]);
});

test("a deleted section returns in its place, with its link and text", async () => {
  const version = { ...NOW, sections: [section("a"), section("b"), section("c")] };
  leave(sectionPart(version, "b", false), 'Section "Title b"');
  await open({ type: "guide", initial: { ...NOW, sections: [section("a"), section("c")] } });
  expect(draft.sections.map((one) => [one.id, one.anchor])).toEqual([
    ["a", "link-a"],
    ["b", "link-b"],
    ["c", "link-c"],
  ]);
  expect(textOf("b")).toBe("b");
  await ctrlZ();
  expect(draft.sections.map((one) => one.id)).toEqual(["a", "c"]);
});

test("a changed section gets its old title and text, in its own editor", async () => {
  const version = { ...NOW, sections: [section("a"), section("b", "old b")] };
  leave(sectionPart(version, "b", false), 'Section "Title b"');
  const renamed = { ...section("b", "new b"), title: "Renamed" };
  await open({ type: "guide", initial: { ...NOW, sections: [section("a"), renamed] } });
  expect([textOf("a"), textOf("b"), draft.sections[1]!.title]).toEqual(["a", "old b", "Title b"]);
  await act(async () => undo!());
  expect([textOf("b"), draft.sections[1]!.title]).toEqual(["new b", "Renamed"]);
});

test("a section whose link is taken gets a new one, and the message says so", async () => {
  const version = { ...NOW, sections: [section("b")] };
  leave(sectionPart(version, "b", false), "Section");
  await open({ type: "guide", initial: { ...NOW, sections: [{ ...section("d"), anchor: "link-b" }] } });
  expect(draft.sections.map((one) => one.anchor)).toEqual([null, "link-b"]);
  expect(toasts).toContain("Another section has its old link now, so this one gets a new link.");
});

test("a part this version can't show isn't put in, nor anything in a post it can't edit", async () => {
  const refused = "This part needs a newer version of the editor, so nothing was brought back.";
  leave(fieldPart({ ...OLD, body: { type: "doc", content: [{ type: "fromTheFuture" }] } }, "body"));
  await open();
  expect([toasts, textOf("body")]).toEqual([[refused], "New text"]);
  await dom.unmount();
  leave(fieldPart(OLD, "title"), "Title");
  await open({ readOnly: true });
  const locked = "This post can't be edited right now, so nothing changed.";
  expect([toasts, draft.title]).toEqual([[refused, locked], "New title"]);
});
