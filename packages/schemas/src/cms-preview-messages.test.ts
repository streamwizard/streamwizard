import { describe, expect, test } from "bun:test";
import { editorMessageSchema, previewMessageSchema, readMessage } from "./cms-preview-messages";

const pane = { name: "the preview's window" };
const from = { window: pane, origin: "https://site.example" };
const shown = { kind: "preview:shown", shows: { page: "draft", lockVersion: 7 } };
const event = (over: object = {}) => ({ source: pane, origin: "https://site.example", data: shown, ...over }) as never;
const read = (over?: object, sender: Parameters<typeof readMessage>[2] = from) =>
  readMessage(previewMessageSchema, event(over), sender);

describe("readMessage", () => {
  test("reads a message from the right window and origin", () => {
    expect(read()).toEqual(shown as never);
    expect(read({ data: { kind: "preview:ready", live: true } })).toEqual({ kind: "preview:ready", live: true });
    expect(read({ data: { kind: "preview:shown", shows: { page: "stopped" } } })).toMatchObject({
      shows: { page: "stopped" },
    });
  });

  test("takes a site that says nothing about the live version for one without it", () => {
    expect(read({ data: { kind: "preview:ready" } })).toEqual({ kind: "preview:ready", live: false });
  });

  test("refuses another window on the same origin", () => {
    expect(read({ source: { name: "another tab" } })).toBeNull();
  });

  test("refuses a sender without a window, also when ours is gone too", () => {
    expect(read({ source: null })).toBeNull();
    expect(read({ source: null }, { ...from, window: null })).toBeNull();
    expect(read({ source: undefined }, { ...from, window: undefined })).toBeNull();
  });

  test.each([
    "https://other.example",
    "http://site.example",
    "https://site.example:8443",
    "https://site.example.other.example",
    "https://sub.site.example",
    "null",
    "",
  ])("refuses origin %p", (origin) => {
    expect(read({ origin })).toBeNull();
  });

  test.each([
    ["nothing", undefined],
    ["text", "preview:ready"],
    ["an unknown kind", { kind: "preview:write" }],
    ["the other side's message", { kind: "preview:refresh" }],
    ["a version that is missing", { kind: "preview:shown", shows: { page: "draft" } }],
    ["a version that is text", { kind: "preview:shown", shows: { page: "draft", lockVersion: "7" } }],
    ["a version below zero", { kind: "preview:shown", shows: { page: "draft", lockVersion: -1 } }],
    ["a version that isn't whole", { kind: "preview:shown", shows: { page: "draft", lockVersion: 1.5 } }],
    ["an unknown page", { kind: "preview:shown", shows: { page: "admin" } }],
  ])("refuses %s", (_what, data) => {
    expect(read({ data })).toBeNull();
  });

  const block = { kind: "block", section: 1, path: [2, 0], node: "paragraph", start: "Open OBS." };

  test.each([
    ["a field", { kind: "field", field: "title" }],
    ["the title of a section", { kind: "section", section: 0, start: "Set up" }],
    ["a block", block],
    ["a block of the body", { ...block, section: undefined }],
  ])("reads a click on %s, and a cursor in it", (_what, place) => {
    expect(read({ data: { kind: "preview:pick", place } })).toEqual({ kind: "preview:pick", place } as never);
    const point = event({ data: { kind: "preview:point", place } });
    expect(readMessage(editorMessageSchema, point, from)).toEqual({ kind: "preview:point", place } as never);
  });

  test("reads a cursor that is nowhere, but no click on nothing", () => {
    const point = { kind: "preview:point", place: null };
    expect(readMessage(editorMessageSchema, event({ data: point }), from)).toEqual(point as never);
    expect(read({ data: { kind: "preview:pick", place: null } })).toBeNull();
  });

  test.each([
    ["another field", { kind: "field", field: "slug" }],
    ["a selector", { kind: "selector", selector: "button" }],
    ["no path", { ...block, path: [] }],
    ["a path that isn't numbers", { ...block, path: ["2"] }],
    ["an index below zero", { ...block, path: [-1] }],
    ["a path without an end", { ...block, path: Array(21).fill(0) }],
    ["more text than the start", { ...block, start: "x".repeat(81) }],
  ])("refuses a place that is %s", (_what, place) => {
    expect(read({ data: { kind: "preview:pick", place } })).toBeNull();
    expect(readMessage(editorMessageSchema, event({ data: { kind: "preview:point", place } }), from)).toBeNull();
  });

  test("drops what isn't in the message's shape", () => {
    expect(read({ data: { ...shown, html: "<p>text</p>" } })).toEqual(shown as never);
    const withText = { kind: "preview:pick", place: { ...block, text: "New text" } };
    expect(read({ data: withText })).toEqual({ kind: "preview:pick", place: block } as never);
    expect(
      readMessage(
        editorMessageSchema,
        event({ data: { kind: "preview:refresh", url: "https://other.example" } }),
        from,
      ),
    ).toEqual({ kind: "preview:refresh" });
  });
});
