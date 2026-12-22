import { afterAll, expect, test } from "bun:test";
import { act } from "react";
import { installDom } from "@/lib/test-dom";

const dom = await installDom();
const { hydrateRoot } = await import("react-dom/client");
const { renderToString } = await import("react-dom/server");
const { MenuShortcut } = await import("./menu-shortcut");
afterAll(() => dom.restore());

/** What the server sends, and what is there once the browser took over. */
async function load(platform: string) {
  Object.defineProperty(navigator, "platform", { value: platform, configurable: true });
  const page = document.body.appendChild(document.createElement("div"));
  page.innerHTML = renderToString(<MenuShortcut name="moveUp" />);
  const texts = () => [...page.querySelectorAll("span > span")].map((one) => one.textContent);
  const sent = texts();
  const problems: unknown[] = [];
  const root = await act(async () =>
    hydrateRoot(page, <MenuShortcut name="moveUp" />, { onRecoverableError: (problem) => problems.push(problem) }),
  );
  const shown = texts();
  await act(async () => root.unmount());
  return { sent, shown, problems };
}

test("the server doesn't know the computer, and the browser takes over without a mismatch", async () => {
  const words = ["Alt Shift ↑", "Alt Shift Up arrow"];
  expect(await load("Win32")).toEqual({ sent: words, shown: words, problems: [] });
  const symbols = ["⌥⇧↑", "Option Shift Up arrow"];
  for (const platform of ["MacIntel", "iPad"])
    expect(await load(platform)).toEqual({ sent: words, shown: symbols, problems: [] });
});
