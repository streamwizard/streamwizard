import { afterAll, expect, mock, spyOn, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import * as viewerFrame from "./use-viewer-frame";
import { CloudOBSViewer } from "./cloud-obs-viewer";

const { useViewerFrame } = viewerFrame;
// The frame only appears after effects, which a static render doesn't run.
spyOn(viewerFrame, "useViewerFrame").mockImplementation((options) => ({
  ...useViewerFrame(options),
  frame: { key: 1, src: `${options.viewerRoot}#token=t` },
}));
afterAll(() => mock.restore());

/** What the frame lets the viewer page do. */
function allowed(props: { clipboardRead?: boolean }): string[] {
  const html = renderToStaticMarkup(
    <CloudOBSViewer
      name="Cloud OBS"
      viewerRoot="https://node.example/instances/1/selkies/"
      getViewerUrl={() => Promise.reject(new Error("not opened"))}
      {...props}
    />,
  );
  return html.match(/<iframe[^>]* allow="([^"]*)"/)?.[1]?.split("; ") ?? [];
}

test("your own desktop can read what you copied, so you can paste into OBS", () => {
  expect(allowed({})).toEqual(["clipboard-read", "clipboard-write", "autoplay", "fullscreen"]);
});

test("without clipboardRead only that is left out", () => {
  expect(allowed({ clipboardRead: false })).toEqual(["clipboard-write", "autoplay", "fullscreen"]);
});
