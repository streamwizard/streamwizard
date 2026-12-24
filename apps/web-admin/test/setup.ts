import { AsyncLocalStorage } from "node:async_hooks";

// Next sets this when its server starts. Without it, a test that loads Next's
// server code (proxy.test.ts) can't log an error.
Object.assign(globalThis, { AsyncLocalStorage });
