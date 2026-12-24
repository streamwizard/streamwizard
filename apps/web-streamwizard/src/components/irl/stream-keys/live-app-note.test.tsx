import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { LiveAppNote } from "./live-app-note";

const render = (...active: boolean[]) =>
  renderToStaticMarkup(<LiveAppNote keys={active.map((is_active) => ({ is_active }))} />);

test("the Live app needs a stream key on the account, so without one that comes first", () => {
  expect(render(true)).toContain("Just sign in.");
  expect(render()).toContain("Create a stream key below first");
});

test("with only a turned-off key signing in isn't enough, so it doesn't say so", () => {
  expect(render(false)).toBe("");
  expect(render(false, true)).toContain("Just sign in.");
});
