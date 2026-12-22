import { installDom } from "@/lib/test-dom";

// React and Radix look for a DOM once, when they are first imported. All test
// files share one process, in whatever order they come. If the first one to
// import them had no DOM, the component tests after it would render nothing.
// So they are loaded here, before any test file, and the DOM is gone again
// for the tests that run without one.
const dom = await installDom();
await import("@repo/ui");
await dom.restore();
