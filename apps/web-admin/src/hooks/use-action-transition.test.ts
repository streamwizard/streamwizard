import { expect, test } from "bun:test";
import { Glob } from "bun";

// A failed request inside React's own useTransition replaces the page with the
// error screen, and what was typed goes with it.
test("only useActionTransition uses React's useTransition", async () => {
  const src = `${import.meta.dir}/..`;
  const found: string[] = [];
  for await (const path of new Glob("**/*.{ts,tsx}").scan(src)) {
    if (/\.test\.tsx?$/.test(path)) continue;
    if (/\buseTransition\b/.test(await Bun.file(`${src}/${path}`).text())) found.push(path);
  }
  expect(found).toEqual(["hooks/use-action-transition.ts"]);
});
