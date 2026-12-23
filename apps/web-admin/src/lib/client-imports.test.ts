import { expect, test } from "bun:test";
import { Glob } from "bun";

// The root "@repo/supabase" entry holds the service-role client. A client
// component takes its row types from "@repo/supabase/types/supabase", with
// `import type`.
const USE_CLIENT = /^(?:\s|\/\/[^\n]*\n|\/\*[\s\S]*?\*\/)*["']use client["']/;
const ROOT_ENTRY = /from\s+["']@repo\/supabase["']/;

test('no "use client" file imports the root @repo/supabase entry', async () => {
  const src = `${import.meta.dir}/..`;
  const found: string[] = [];
  for await (const path of new Glob("**/*.{ts,tsx}").scan(src)) {
    if (/\.test\.tsx?$/.test(path)) continue;
    const text = await Bun.file(`${src}/${path}`).text();
    if (USE_CLIENT.test(text) && ROOT_ENTRY.test(text)) found.push(path);
  }
  expect(found.sort()).toEqual([]);
});
