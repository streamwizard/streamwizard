import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { BetaTool, BetaToolResultBlockParam } from "@anthropic-ai/sdk/resources/beta/messages/messages";

// Know-how for his work, loaded only when a job needs it. The work prompt keeps what every job needs (how his body
// works, how to work, how to report); how to build, mine, dig shapes, farm or craft lives in a guide, one folder per
// kind of job: guides/<name>/SKILL.md, with a frontmatter (name, description) and the guide below it. The model reads
// a guide with the read_guide tool, best in the same turn as its first scan, so it costs no extra round: the guide
// answers at once (nothing goes to the game) and comes back with the scan. Guides arrive as tool results, appended to
// the conversation, so the cached prefix (tools, system prompt) never changes.
//
// To add a guide: add a folder with a SKILL.md and restart ws-server. Its description goes into the tool description,
// so the model knows it exists; say there when the guide helps ("building anything out of blocks: a hut, ...").

export interface WorkGuide {
  name: string;
  /** One line in the tool description: when this guide helps. */
  description: string;
  /** The guide itself, as the model reads it. */
  text: string;
}

/** A SKILL.md: `---`, `key: value` lines, `---`, then the guide. Throws on anything else, so a broken guide stops the start. */
export function parseGuide(folder: string, source: string): WorkGuide {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(source);
  if (!match) throw new Error(`guide ${folder}: SKILL.md must start with a --- frontmatter --- block`);
  const meta: Record<string, string> = {};
  for (const line of match[1]!.split(/\r?\n/)) {
    const at = line.indexOf(":");
    if (at > 0) meta[line.slice(0, at).trim()] = line.slice(at + 1).trim();
  }
  const text = match[2]!.trim();
  if (meta.name !== folder) throw new Error(`guide ${folder}: frontmatter name must be "${folder}" (is "${meta.name ?? ""}")`);
  if (!/^[a-z][a-z0-9_]{0,31}$/.test(folder)) throw new Error(`guide ${folder}: folder name must be lowercase letters, digits and _`);
  if (!meta.description) throw new Error(`guide ${folder}: frontmatter needs a description`);
  if (!text) throw new Error(`guide ${folder}: the guide is empty`);
  return { name: folder, description: meta.description, text };
}

/** Every guide folder under `dir`, sorted by name (a stable order keeps the tool description, and so the cache, the same). */
export function loadGuides(dir: string): Map<string, WorkGuide> {
  const guides = new Map<string, WorkGuide>();
  const folders = readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  for (const folder of folders) guides.set(folder, parseGuide(folder, readFileSync(join(dir, folder, "SKILL.md"), "utf8")));
  return guides;
}

export const GUIDES = loadGuides(import.meta.dir);
export const GUIDE_NAMES = [...GUIDES.keys()];

export const GUIDE_TOOL_NAME = "read_guide";

/** The tool that reads a guide. Its description lists every guide, so the model knows what it can look up. */
export const GUIDE_TOOL: BetaTool = {
  name: GUIDE_TOOL_NAME,
  description: `Read the know-how for a kind of job, before you plan it. Answers at once and costs no step, so read every guide the job needs in your first turn, next to the scan. The guides:\n${[...GUIDES.values()].map((g) => `- ${g.name}: ${g.description}`).join("\n")}`,
  input_schema: {
    type: "object",
    properties: { name: { type: "string", enum: GUIDE_NAMES } },
    required: ["name"],
    additionalProperties: false,
  },
};

/** The answer to one read_guide call. `read` holds the guides already read in this piece of work, and gains this one. */
export function readGuide(toolUseId: string, input: unknown, read: Set<string>, guides: Map<string, WorkGuide> = GUIDES): BetaToolResultBlockParam {
  const name = input && typeof input === "object" ? (input as { name?: unknown }).name : undefined;
  const guide = typeof name === "string" ? guides.get(name) : undefined;
  if (!guide) {
    return { type: "tool_result", tool_use_id: toolUseId, is_error: true, content: `there is no guide called ${String(name).slice(0, 40)}: the guides are ${[...guides.keys()].join(", ")}` };
  }
  if (read.has(guide.name)) return { type: "tool_result", tool_use_id: toolUseId, content: `You read the ${guide.name} guide already: it is above.` };
  read.add(guide.name);
  return { type: "tool_result", tool_use_id: toolUseId, content: guide.text };
}
