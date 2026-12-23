import { openTestBrowser } from "../src/lib/test-browser";

// posthog-js looks for a browser once, when it is first imported. Without
// this, a test of the real SDK would pass or fail by which test file happened
// to import it first. The recorder is a separate script the SDK otherwise
// loads from the network.
const browser = openTestBrowser();
await import("posthog-js");
await import("posthog-js/dist/posthog-recorder");
browser.close();
