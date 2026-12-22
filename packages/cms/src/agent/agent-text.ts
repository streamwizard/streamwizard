import { DOC_VERSION, isFutureDoc } from "../doc-version";
import { inlineText, sanitizeDoc, walk, type Doc, type DocNode } from "../doc";
import { MAX_FORMATTED_TEXT } from "../markdown/markdown-html";
import { markdownToDoc } from "../markdown/markdown-doc";

// Text an AI agent sends: Markdown, or our own document format. It is cleaned
// by sanitizeDoc like everything the editor saves. The editor quietly leaves
// out what a page can't show, because a person sees the result right away.
// An agent doesn't, so here every such thing is a problem to fix, and nothing
// is stored until there are none.

export interface TextProblem {
  /** Which part of the input: "title", "sections.2.body". */
  where: string;
  message: string;
}

/** The longest body, in Markdown. */
export const AGENT_MARKDOWN_MAX = 100_000;
/** Enough to work with. The same mistake on every line isn't more helpful. */
const MAX_PROBLEMS_PER_TEXT = 20;

// Control characters (Postgres stores no zero byte), and the marks that make
// text read differently from what is stored. Half an emoji can't be stored either.
const HIDDEN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\ufffe\uffff]|\p{Surrogate}/u;
const NO_HIDDEN = "Take out the invisible control characters.";
const HTML = /<\/?[a-z][a-z0-9-]*(?:\s[^<>]*)?\/?>|<!--/i;

const NO_HTML = "Raw HTML isn't allowed. To show a tag as text, format it as code.";

/** What is wrong with a piece of plain text, like a title. Null when nothing is. */
export function plainTextProblem(text: string): string | null {
  if (HIDDEN.test(text)) return NO_HIDDEN;
  return HTML.test(text) ? "Raw HTML isn't allowed here." : null;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Children that sanitizeDoc drops without a word: what isn't a block at all,
 * and text without text. A loop, not recursion: the input can be any depth.
 */
function malformedAt(input: Record<string, unknown>): string | null {
  const todo: { node: Record<string, unknown>; path: string }[] = [{ node: input, path: "" }];
  for (let next = todo.pop(); next; next = todo.pop()) {
    const { node, path } = next;
    if (node.content === undefined) continue;
    if (!Array.isArray(node.content)) return path;
    for (const [index, child] of node.content.entries()) {
      const at = path ? `${path}.${index}` : String(index);
      if (!isRecord(child) || typeof child.type !== "string") return at;
      if (child.type === "text" && (typeof child.text !== "string" || !child.text)) return at;
      todo.push({ node: child, path: at });
    }
  }
  return null;
}

function count(doc: Pick<DocNode, "content">): number {
  let nodes = 0;
  const todo = [doc];
  for (let node = todo.pop(); node; node = todo.pop()) {
    nodes += node.content?.length ?? 0;
    if (node.content) todo.push(...node.content);
  }
  return nodes;
}

/** The size and address of a picture come from the media library when a post goes live, never from an agent. */
function withoutImageFacts(node: DocNode): DocNode {
  if (node.type === "image" && node.attrs) {
    const { src: _src, width: _width, height: _height, ...attrs } = node.attrs;
    return { ...node, attrs };
  }
  return node.content ? { ...node, content: node.content.map(withoutImageFacts) } : node;
}

/** What sanitizeDoc has no opinion on. */
function contentProblems(doc: Doc): string[] {
  const problems: string[] = [];
  walk(doc, (node) => {
    if ([node.text, ...Object.values(node.attrs ?? {})].some((value) => typeof value === "string" && HIDDEN.test(value)))
      problems.push(NO_HIDDEN);
    if (node.type.startsWith("challenge")) problems.push("Challenge blocks can only be added in the editor.");
    if (!node.content?.some((child) => child.type === "text")) return;
    if (node.type !== "codeBlock" && inlineText(node).length > MAX_FORMATTED_TEXT)
      problems.push(`A paragraph can have up to ${MAX_FORMATTED_TEXT} characters. Split it up.`);
    const prose = { ...node, content: node.content.filter((child) => !child.marks?.some(({ type }) => type === "code")) };
    const tag = node.type === "codeBlock" ? null : HTML.exec(inlineText(prose))?.[0];
    if (tag) problems.push(`${NO_HTML} Found: ${tag.slice(0, 60)}`);
    for (const child of node.content) {
      const types = child.marks?.map(({ type }) => type) ?? [];
      if (types.includes("code") && types.includes("link"))
        problems.push(`Code can't be a link: "${(child.text ?? "").slice(0, 60)}".`);
    }
  });
  return problems;
}

/** In the editor code has no other formatting, so it doesn't here either. */
function plainCode(node: DocNode): DocNode {
  if (node.marks?.some(({ type }) => type === "code")) return { ...node, marks: [{ type: "code" }] };
  return node.content ? { ...node, content: node.content.map(plainCode) } : node;
}

function parse(input: unknown): { doc: unknown; problems: string[] } {
  if (typeof input !== "string") {
    if (!isRecord(input) || input.type !== "doc")
      return { doc: null, problems: ['Send Markdown as text, or a document: {"type": "doc", "content": […]}.'] };
    if (isFutureDoc(input)) return { doc: null, problems: [`This format is newer than version ${DOC_VERSION}.`] };
    const at = malformedAt(input);
    return at === null
      ? { doc: input, problems: [] }
      : { doc: null, problems: [`There is no usable block at ${at || "the top"}. Leave empty text out.`] };
  }
  if (input.length > AGENT_MARKDOWN_MAX)
    return { doc: null, problems: [`This has ${input.length} characters. Up to ${AGENT_MARKDOWN_MAX} fit.`] };
  if (HIDDEN.test(input)) return { doc: null, problems: [NO_HIDDEN] };
  const long = input.split("\n").findIndex((line) => line.length > MAX_FORMATTED_TEXT);
  if (long >= 0)
    return { doc: null, problems: [`Line ${long + 1} is too long. Keep lines under ${MAX_FORMATTED_TEXT} characters.`] };
  const { doc, images } = markdownToDoc(input);
  return {
    doc,
    problems: images.map(
      (src) => `Markdown can't hold an image (${src.slice(0, 100) || "no address"}). Leave it to the editor, or send a document with an image from the media library.`,
    ),
  };
}

/** Reads one body. `doc` is only there when nothing is wrong with it. */
export function readAgentText(input: unknown, where: string): { doc: Doc | null; problems: TextProblem[] } {
  const refuse = (messages: string[]) => ({
    doc: null,
    problems: [...new Set(messages)].slice(0, MAX_PROBLEMS_PER_TEXT).map((message) => ({ where, message })),
  });
  const parsed = parse(input);
  if (parsed.doc === null) return refuse(parsed.problems);
  const { doc, issues } = sanitizeDoc(parsed.doc);
  const problems = [
    ...parsed.problems,
    ...issues.map(({ path, detail }) => (path ? `${detail} (at ${path})` : detail)),
    ...contentProblems(doc),
  ];
  // sanitizeDoc says nothing about a list without items or a break inside code.
  if (problems.length === 0 && typeof input !== "string" && count(doc) !== count(parsed.doc as Doc))
    problems.push("A list, quote, callout or table is empty, or code holds more than text.");
  if (problems.length > 0) return refuse(problems);
  return { doc: { ...doc, content: doc.content.map((node) => plainCode(withoutImageFacts(node))) }, problems: [] };
}
