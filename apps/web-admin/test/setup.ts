import { installDom } from "@/lib/test-dom";

// React and Radix look for a DOM once, when they are first imported. Without
// one, menus and dialogs stay empty for the rest of the run, so a component
// test would pass or fail by which test file happened to run before it.
const dom = await installDom();
await import("@repo/ui");
await dom.restore();
