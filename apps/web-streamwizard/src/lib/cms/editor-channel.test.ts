import { describe, expect, it, mock } from "bun:test";
import { onEditorRefresh, tellEditor, whenDrawn } from "./editor-channel";

const EDITOR = "https://admin.example";
const ready = { kind: "preview:ready", live: true } as const;

function openPage(framed = true) {
  const page = Object.assign(new EventTarget(), { parent: { postMessage: mock() } });
  if (!framed) Object.assign(page, { parent: page, postMessage: mock() });
  const refresh = mock();
  const stop = onEditorRefresh(page as never, EDITOR, refresh);
  const receive = (over: object = {}) =>
    page.dispatchEvent(
      Object.assign(new Event("message"), {
        source: page.parent,
        origin: EDITOR,
        data: { kind: "preview:refresh" },
        ...over,
      }),
    );
  return { page: page as never, parent: page.parent, refresh, stop, receive };
}

describe("a preview in the editor's pane", () => {
  it("refreshes when the editor asks, until it stops listening", () => {
    const { receive, refresh, stop } = openPage();
    receive();
    expect(refresh).toHaveBeenCalledTimes(1);
    stop();
    receive();
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("does nothing for another window, another origin or other content", () => {
    const { receive, refresh } = openPage();
    receive({ source: { postMessage: mock() } });
    receive({ origin: "https://other.example" });
    receive({ data: { kind: "preview:write", text: "Hello" } });
    receive({ data: "preview:refresh" });
    expect(refresh).not.toHaveBeenCalled();
  });

  it("posts to the editor's exact origin", () => {
    const { page, parent } = openPage();
    tellEditor(page, EDITOR, ready);
    expect(parent.postMessage.mock.calls).toEqual([[ready, EDITOR]]);
  });
});

it("a preview in its own tab says nothing and listens to nobody", () => {
  const { page, parent, receive, refresh } = openPage(false);
  tellEditor(page, EDITOR, ready);
  expect(parent.postMessage).not.toHaveBeenCalled();
  receive();
  expect(refresh).not.toHaveBeenCalled();
});

describe("whenDrawn", () => {
  const image = (complete: boolean, naturalWidth: number) =>
    Object.assign(new EventTarget(), { complete, naturalWidth }) as never as HTMLImageElement;

  it("doesn't wait without an image, or for one that is in", () => {
    const then = mock();
    whenDrawn(null, then);
    whenDrawn(image(true, 1200), then);
    expect(then).toHaveBeenCalledTimes(2);
  });

  it("waits for one that is loading, and forgets it when asked to", () => {
    const then = mock();
    const loading = image(false, 1200);
    whenDrawn(loading, then);
    expect(then).not.toHaveBeenCalled();
    loading.dispatchEvent(new Event("load"));
    expect(then).toHaveBeenCalledTimes(1);

    const older = image(false, 0);
    whenDrawn(older, then)();
    older.dispatchEvent(new Event("load"));
    expect(then).toHaveBeenCalledTimes(1);
  });

  it("never says an image is in that couldn't load", () => {
    const then = mock();
    const broken = image(true, 0);
    whenDrawn(broken, then);
    broken.dispatchEvent(new Event("error"));
    expect(then).not.toHaveBeenCalled();
  });
});
