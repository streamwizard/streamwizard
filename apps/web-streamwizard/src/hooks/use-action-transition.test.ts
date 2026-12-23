import { expect, test } from "bun:test";
import { Glob } from "bun";

// A failed request inside React's own useTransition replaces the page with the
// error screen, and what was typed goes with it. These only refresh the page or
// catch the failure themselves, except widget-library-modal: move that one over
// when you touch it. Don't add files here.
const PLAIN_TRANSITIONS = [
  "components/onboarding/setup-blocker-card.tsx",
  "components/onboarding/steps/discord-step.tsx",
  "components/onboarding/steps/pick-overlay-step.tsx",
  "components/overlays/editor/library/widget-library-modal.tsx",
  "components/public/cms/content-hub.tsx",
  "components/public/cms/preview/preview-bridge.tsx",
  "components/shared/demo/use-demo-panel.ts",
  "components/stream/stream-info-panel.tsx",
];

test("server actions in a transition go through useActionTransition", async () => {
  const src = `${import.meta.dir}/..`;
  const found: string[] = [];
  for await (const path of new Glob("**/*.{ts,tsx}").scan(src)) {
    if (/\.test\.tsx?$/.test(path)) continue;
    if (/\buseTransition\b/.test(await Bun.file(`${src}/${path}`).text())) found.push(path);
  }
  expect(found.sort()).toEqual([...PLAIN_TRANSITIONS, "hooks/use-action-transition.ts"].sort());
});
