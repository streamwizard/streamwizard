import { mock } from "bun:test";

interface CookieOptions {
  maxAge?: number;
  [option: string]: unknown;
}

/**
 * The cookies of one browser, for code that reads and sets them through
 * next/headers. Call it before importing that code, and `restore` afterwards.
 */
export async function fakeCookieJar() {
  const real = { ...(await import("next/headers")) };
  const values = new Map<string, string>();
  /** Every cookie that was set, with its options. */
  const written: { name: string; value: string; options: CookieOptions }[] = [];
  const jar = {
    get: (name: string) => (values.has(name) ? { name, value: values.get(name) } : undefined),
    set: (name: string, value: string, options: CookieOptions = {}) => {
      written.push({ name, value, options });
      if (options.maxAge === 0) values.delete(name);
      else values.set(name, value);
    },
  };
  mock.module("next/headers", () => ({ ...real, cookies: async () => jar }));
  return {
    values,
    written,
    clear: () => {
      values.clear();
      written.length = 0;
    },
    restore: () => mock.module("next/headers", () => real),
  };
}
