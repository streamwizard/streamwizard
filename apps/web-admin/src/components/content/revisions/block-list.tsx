import { blockText, type Block } from "@repo/cms/diff/blocks";
import { blockDetails, blockName, changeNotes } from "@repo/cms/diff/describe";
import type { BlockChange, DocDiff } from "@repo/cms/diff/diff-docs";
import type { RevisionImages } from "@/lib/cms/revisions/names";
import { cn } from "@/lib/utils";
import { DiffText, Note } from "./diff-text";
import { ImagePair } from "./image-pair";

// A compared body, top to bottom. Long stretches nothing changed in fold down
// to a count, with one block of context on either side.

const CONTEXT = 1;

type Kind = BlockChange["kind"];
type Chunk = { changes: BlockChange[] } | { skipped: number };

function fold(changes: BlockChange[]): Chunk[] {
  const chunks: Chunk[] = [];
  changes.forEach((change, index) => {
    const near = changes.slice(Math.max(0, index - CONTEXT), index + CONTEXT + 1).some((item) => item.kind !== "same");
    const last = chunks.at(-1);
    if (near && last && "changes" in last) last.changes.push(change);
    else if (near) chunks.push({ changes: [change] });
    else if (last && "skipped" in last) last.skipped++;
    else chunks.push({ skipped: 1 });
  });
  return chunks;
}

const ROW: Record<Kind, { sign: string; label: string; className: string }> = {
  removed: { sign: "−", label: "Removed:", className: "bg-destructive/5" },
  added: { sign: "+", label: "Added:", className: "bg-added/5" },
  changed: { sign: "~", label: "Changed:", className: "" },
  same: { sign: "", label: "", className: "text-muted-foreground" },
};

/** A row or a cell gets a box, the text inside a cell doesn't get another one. */
const nestedClass = (parent: Block) => cn("min-w-16", !/^table(Cell|Header)$/.test(parent.type) && "rounded-md border px-2 py-1");

/** The rows inside a block: table cells next to each other, everything else below each other. */
function Inside({ block, children }: { block: Block; children: React.ReactNode }) {
  return <ul className={cn("mt-1 gap-2 text-foreground", block.type === "tableRow" ? "flex flex-wrap" : "grid")}>{children}</ul>;
}

/** A block that came or went, with everything in it. */
function WholeBlock({ block, kind, images }: { block: Block; kind: "added" | "removed"; images: RevisionImages }) {
  const details = blockDetails(block);
  const id = String(block.attrs.assetId ?? "");
  return (
    <>
      {block.runs.length > 0 && <DiffText parts={block.runs.map((run) => ({ kind, ...run }))} />}
      {id && <ImagePair from={kind === "removed" ? id : null} to={kind === "added" ? id : null} images={images} />}
      {details.length > 0 && (
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 text-xs">
          {details.map(({ label, text }) => (
            <div key={label} className="contents">
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="min-w-0 break-words whitespace-pre-wrap">{text}</dd>
            </div>
          ))}
        </dl>
      )}
      {block.children.length > 0 && (
        <Inside block={block}>
          {block.children.map((child, index) => (
            <li key={index} className={nestedClass(block)}>
              <WholeBlock block={child} kind={kind} images={images} />
            </li>
          ))}
        </Inside>
      )}
    </>
  );
}

function BlockRow({ change, images, parent }: { change: BlockChange; images: RevisionImages; parent?: Block }) {
  const nested = parent !== undefined;
  const { sign, label, className } = ROW[change.kind];
  const block = change.kind === "removed" ? change.before : change.after;
  const notes = change.kind === "changed" ? changeNotes(change) : [];
  const isCode = block.type === "codeBlock";
  // The name of an unchanged line says nothing, unless it has no text to show.
  const text = change.kind === "same" ? blockText(block) : "";
  return (
    <li
      className={cn(
        "flex gap-3",
        parent ? nestedClass(parent) : "px-4 py-2 [contain-intrinsic-size:auto_4rem] [content-visibility:auto]",
        className,
      )}
    >
      {!nested && (
        <span aria-hidden className="w-3 shrink-0 text-muted-foreground">
          {sign}
        </span>
      )}
      <div className="min-w-0 flex-1">
        {change.kind === "same" ? (
          <p className={cn("break-words whitespace-pre-wrap", isCode && "line-clamp-3 font-mono text-xs")}>
            {text || blockName(block)}
          </p>
        ) : (
          <>
            <p className="text-xs text-muted-foreground">
              <span className={cn(nested && change.kind === "changed" && "sr-only")}>
                <span className="sr-only">{label} </span>
                {blockName(block)}
              </span>
              {notes.map((note, index) => (
                <span key={index}>
                  <span className={cn(nested && index === 0 && "sr-only")}> · </span>
                  <Note note={note} />
                </span>
              ))}
            </p>
            <div className={cn("break-words whitespace-pre-wrap", isCode && "font-mono text-xs leading-5")}>
              {change.kind === "changed" ? (
                <>
                  <DiffText parts={change.parts} />
                  {block.type === "image" && (
                    <ImagePair from={String(change.before.attrs.assetId)} to={String(change.after.attrs.assetId)} images={images} />
                  )}
                  {change.children.length > 0 && (
                    <Inside block={block}>
                      {change.children.map((child, index) => (
                        <BlockRow key={index} change={child} images={images} parent={block} />
                      ))}
                    </Inside>
                  )}
                </>
              ) : (
                <WholeBlock block={block} kind={change.kind} images={images} />
              )}
            </div>
          </>
        )}
      </div>
    </li>
  );
}

export function BlockList({ diff, images }: { diff: DocDiff; images: RevisionImages }) {
  if (diff.unexplained) return <p className="px-4 py-2">Something else changed here.</p>;
  return fold(diff.changes).map((chunk, index) =>
    "skipped" in chunk ? (
      <p key={index} className="border-y bg-muted/40 px-4 py-1 text-xs text-muted-foreground">
        {chunk.skipped} unchanged {chunk.skipped === 1 ? "block" : "blocks"}
      </p>
    ) : (
      <ul key={index}>
        {chunk.changes.map((change, row) => (
          <BlockRow key={row} change={change} images={images} />
        ))}
      </ul>
    ),
  );
}
