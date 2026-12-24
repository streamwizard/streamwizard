import { mock } from "bun:test";
import { AsyncLocalStorage } from "node:async_hooks";

// `server-only` throws on import unless Next's bundler swaps it out, which
// bun's test runner doesn't do.
mock.module("server-only", () => ({}));

// Next sets this when its server starts. Without it, a test that loads Next's
// server code (proxy.test.ts) can't log an error.
Object.assign(globalThis, { AsyncLocalStorage });
