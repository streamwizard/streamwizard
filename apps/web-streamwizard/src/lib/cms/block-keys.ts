import type { DocNode } from "@repo/cms";

/**
 * React keys for the blocks of a document. A preview shows the next version of
 * a draft in the same page, and a video that React moves or makes again starts
 * over. So a video is known by what it plays, and the blocks after it are
 * counted from there: text added or removed above it changes nothing from the
 * video on.
 */
export function blockKeys(blocks: DocNode[]): string[] {
  const seen = new Map<string, number>();
  let after = "";
  let count = 0;
  return blocks.map((block) => {
    if (block.type !== "embed") return `${after}${count++}`;
    const video = `${block.attrs?.provider}-${block.attrs?.id}`;
    const nth = seen.get(video) ?? 0;
    seen.set(video, nth + 1);
    after = `${video}-${nth}.`;
    count = 0;
    return after;
  });
}
