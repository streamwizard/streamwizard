import { appendFileSync } from "node:fs";
import { ADMIN_URL } from "./support/env";
import { logOf } from "./support/servers";
import { expect, test } from "./support/test";

// Every other test relies on `watch` to notice what its own checks don't.
// This one breaks things and looks whether it did.

const BROKEN_PAGE = `<!doctype html><meta charset="utf-8"><h1>Fine</h1><script>
  fetch("/broken-answer");
  console.error("a logged problem");
  Promise.reject(new Error("a rejected promise"));
  reportError(new Error("a reported error"));
  document.querySelector("h1").textContent = "This page didn\u2019t load";
  setTimeout(() => { document.querySelector("h1").textContent = "Fine"; throw new Error("a thrown error"); });
</script>`;

test("a test fails when something breaks on the way", { tag: "@pr" }, async ({ page, watch }) => {
  await page.route(`${ADMIN_URL}/broken`, (route) => route.fulfill({ contentType: "text/html", body: BROKEN_PAGE }));
  await page.route(`${ADMIN_URL}/broken-answer`, (route) => route.fulfill({ status: 500 }));
  await page.goto("/broken");
  appendFileSync(logOf("admin"), "[e2e.self-check] TypeError: an error on the server\n");

  const breaks = [
    /error screen: This page didn't load/,
    /a logged problem/,
    /a rejected promise/,
    /a reported error/,
    /a thrown error/,
    /500 for GET .*\/broken-answer/,
    /admin: .*an error on the server/,
  ];
  for (const problem of breaks) {
    await expect.poll(() => watch.problems().join("\n")).toMatch(problem);
  }
  for (const problem of breaks) watch.expect(problem);
  expect(watch.problems()).toEqual([]);
});
