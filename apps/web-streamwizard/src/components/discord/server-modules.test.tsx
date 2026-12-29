import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { DISCORD_MODULES } from "@/lib/discord/pages";
import type { ModulePart } from "./module-card";
import { NeedsAttention, ServerModules } from "./server-modules";

const part = (page: string, problems: string[] = []): ModulePart => ({ page, label: `The ${page}`, state: "On", works: true, problems });
const modules = DISCORD_MODULES.map((module, index) => ({ module, parts: index === 0 ? [part("a"), part("b", ["Its role is gone."])] : [part(module.segment)] }));

test("every module is on the page once", () => {
  const html = renderToStaticMarkup(<ServerModules guildId="1" modules={modules} />);
  for (const { label } of DISCORD_MODULES) expect(html).toContain(label);
  expect(html.split('data-slot="card"').length - 1).toBe(DISCORD_MODULES.length);
});

test("what is wrong is told on top, with the way there, and nothing when all is well", () => {
  const html = renderToStaticMarkup(<NeedsAttention guildId="1" modules={modules} />);
  expect(html).toContain("This needs your attention");
  expect(html).toContain('href="/dashboard/discord/1/b"');
  expect(html).not.toContain("The a");
  expect(renderToStaticMarkup(<NeedsAttention guildId="1" modules={modules.slice(1)} />)).toBe("");
});
