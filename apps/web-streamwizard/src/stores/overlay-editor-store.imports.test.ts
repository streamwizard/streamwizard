import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";

/* What the overlay editor's store and widget list load, read from the imports. */

const SRC = join(import.meta.dir, "..");
const STORE = join(SRC, "stores/overlay-editor-store.ts");
const REGISTRY = join(SRC, "components/overlays/registry/overlay-widget-registry.tsx");

const transpilers = { ts: new Bun.Transpiler({ loader: "ts" }), tsx: new Bun.Transpiler({ loader: "tsx" }) };

/** The modules a file loads when it is imported. Type imports load nothing. */
function importsOf(file: string): string[] {
  const { imports } = transpilers[file.endsWith("x") ? "tsx" : "ts"].scan(readFileSync(file, "utf8"));
  return imports.filter((i) => i.kind === "import-statement").map((i) => i.path);
}

/** Every file of this app that importing `entry` loads, with what each one imports. */
function loadedBy(entry: string): Map<string, string[]> {
  const loaded = new Map<string, string[]>();
  const queue = [entry];
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (loaded.has(file)) continue;
    const own = importsOf(file).map((path) =>
      path.startsWith("@/") || path.startsWith(".") ? Bun.resolveSync(path.replace(/^@\//, `${SRC}/`), dirname(file)) : path
    );
    loaded.set(file, own);
    queue.push(...own.filter((path) => path.startsWith(SRC)));
  }
  return loaded;
}

const appFiles = (loaded: Map<string, string[]>) => [...loaded.keys()].map((file) => relative(SRC, file));

test("the editor store loads no widget panels and no components", () => {
  const loaded = loadedBy(STORE);

  // The walk does reach the widget list the store works with.
  expect(appFiles(loaded)).toContain("components/overlays/registry/overlay-widget-data.ts");
  expect(appFiles(loaded).filter((file) => /-(settings|canvas)\.tsx$|registry\/overlay-widget-registry|inspector-fields\//.test(file))).toEqual([]);

  const drawing = [...loaded].filter(([, imports]) => imports.some((path) => ["react", "lucide-react", "@repo/ui"].includes(path)));
  expect(drawing.map(([file]) => relative(SRC, file))).toEqual([]);
});

test("the widget list with its panels loads the store, never the other way around", () => {
  const importersOf = (target: string) => [...loadedBy(REGISTRY)].filter(([, imports]) => imports.includes(target)).map(([file]) => file);

  // The panels work on the store, so the walk from the list reaches it.
  expect(importersOf(STORE).length).toBeGreaterThan(0);
  expect(importersOf(REGISTRY)).toEqual([]);
  expect([...loadedBy(STORE)].filter(([, imports]) => imports.includes(STORE))).toEqual([]);
});
