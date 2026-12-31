import { afterAll, expect, spyOn, test } from "bun:test";
import { act } from "react";
import { installDom } from "@/lib/test-dom";
import type { PendingEntry } from "@/types/widget-library";

// The widget's scripts only run with the nonce of the page, which the server's
// markup can't hold: a reload has to end with the document the browser made.

const dom = await installDom();
const { hydrateRoot } = await import("react-dom/client");
const { renderToString } = await import("react-dom/server");
const { SubmissionPreview } = await import("./submission-preview");
const logged = spyOn(console, "error");

afterAll(async () => {
  logged.mockRestore();
  await dom.restore();
});

test("after a reload the widget's scripts have the page's nonce", async () => {
  const entry = {
    title: "Counter",
    source: { name: "Counter", html: "<p>0</p>", js: "startCounter()", extra_css: "", fields: {} },
  } as unknown as PendingEntry;

  const markup = renderToString(<SubmissionPreview entry={entry} />);
  expect(markup).toContain("<iframe");
  expect(markup).not.toContain("startCounter()");

  // As in a browser: the attribute is there but empty, and only the property has the value.
  document.head.innerHTML = '<script nonce=""></script>';
  document.querySelector("script")!.nonce = "page-nonce";
  const page = document.body.appendChild(document.createElement("div"));
  page.innerHTML = markup;
  const recovered: unknown[] = [];
  const root = await act(async () =>
    hydrateRoot(page, <SubmissionPreview entry={entry} />, { onRecoverableError: (error) => recovered.push(error) }),
  );

  const frame = page.querySelector("iframe")!;
  expect(frame.srcdoc).toContain("startCounter()");
  const scripts = frame.srcdoc.match(/<script[^>]*>/g)!;
  expect(scripts.filter((tag) => !tag.includes('nonce="page-nonce"'))).toEqual([]);
  expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
  expect(recovered).toEqual([]);
  expect(logged).not.toHaveBeenCalled();
  await act(async () => root.unmount());
});
