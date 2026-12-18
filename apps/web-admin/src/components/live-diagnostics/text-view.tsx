"use client";

import { useDeferredValue, useEffect, useId, useMemo, useRef, useState, useTransition } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ChevronDown, ChevronUp, Copy, Eye, Info, Search } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@repo/ui/components/ui/button";
import { Collapsible, CollapsibleContent } from "@repo/ui/components/ui/collapsible";
import { Input } from "@repo/ui/components/ui/input";
import { Label } from "@repo/ui/components/ui/label";
import { Switch } from "@repo/ui/components/ui/switch";
import type { DataResult } from "@/lib/actions/action-error";
import { isHeatLine } from "@/lib/live-diagnostics/phone-events";
import { cn } from "@/lib/utils";

// Inline "View" of a diagnostics text file (SWIRL-498, SWIRL-506): search with
// highlight, line numbers, filters. The text was redacted on the server and
// is only ever rendered as React text nodes, never as HTML. Up to 2 MiB, so
// only the rows in view are in the DOM.

/** `text` cut into the parts that match `query` (any case) and the parts between. */
export function splitMatches(text: string, query: string): { text: string; match: boolean }[] {
  if (!query) return [{ text, match: false }];
  const parts: { text: string; match: boolean }[] = [];
  const lower = text.toLowerCase();
  const q = query.toLowerCase();
  let at = 0;
  for (let i = lower.indexOf(q); i !== -1; i = lower.indexOf(q, i + q.length)) {
    if (i > at) parts.push({ text: text.slice(at, i), match: false });
    parts.push({ text: text.slice(i, i + q.length), match: true });
    at = i + q.length;
  }
  if (at < text.length) parts.push({ text: text.slice(at), match: false });
  return parts;
}

export function HighlightedText({ text, query }: { text: string; query: string }) {
  return (
    <>
      {splitMatches(text, query).map((part, i) =>
        part.match ? (
          <mark key={i} className="rounded-sm bg-primary/30 text-foreground underline decoration-2 underline-offset-2">
            {part.text}
          </mark>
        ) : (
          part.text
        ),
      )}
    </>
  );
}

function Toggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  const id = useId();
  return (
    <div className="flex min-h-11 items-center gap-2 md:min-h-0">
      <Switch id={id} checked={checked} onCheckedChange={onChange} />
      <Label htmlFor={id} className="text-xs font-normal">
        {label}
      </Label>
    </div>
  );
}

export interface TextPanelOptions {
  /** One line above the text, like "Times in this file are the phone's local time." */
  note?: string;
  /** Offer "Hide heat lines" (on at first): the phone's event log. */
  heatToggle?: boolean;
}

export function TextPanel({ text, onClose, note, heatToggle = false }: { text: string; onClose?: () => void } & TextPanelOptions) {
  const [wrap, setWrap] = useState(false);
  const [hideHeat, setHideHeat] = useState(heatToggle);
  const [onlyMatching, setOnlyMatching] = useState(false);
  const [query, setQuery] = useState("");
  const [current, setCurrent] = useState(0);
  const deferredQuery = useDeferredValue(query.trim());
  const parentRef = useRef<HTMLDivElement>(null);

  const lines = useMemo(() => (text === "" ? [] : text.replace(/\n$/, "").split("\n")), [text]);
  const visible = useMemo(() => lines.map((line, i) => ({ n: i + 1, line })).filter((l) => !(hideHeat && isHeatLine(l.line))), [lines, hideHeat]);
  const q = deferredQuery.toLowerCase();
  const matching = useMemo(() => (q ? visible.filter((l) => l.line.toLowerCase().includes(q)) : []), [visible, q]);
  const shown = onlyMatching && q ? matching : visible;
  // Row index in `shown` of each match, for next and previous.
  const matchRows = useMemo(() => {
    if (!q) return [];
    if (shown === matching) return matching.map((_, i) => i);
    const set = new Set(matching.map((l) => l.n));
    return shown.flatMap((l, i) => (set.has(l.n) ? [i] : []));
  }, [q, shown, matching]);

  const virtualizer = useVirtualizer({
    count: shown.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 19,
    overscan: 30,
  });

  useEffect(() => setCurrent(0), [q, hideHeat, onlyMatching]);
  const currentRow = matchRows.length ? matchRows[Math.min(current, matchRows.length - 1)] : undefined;
  useEffect(() => {
    if (currentRow !== undefined) virtualizer.scrollToIndex(currentRow, { align: "center" });
  }, [currentRow, virtualizer]);

  const step = (by: number) => {
    if (matchRows.length) setCurrent((c) => (c + by + matchRows.length) % matchRows.length);
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success("Copied");
    } catch {
      toast.error("Couldn't copy. Select the text instead.");
    }
  };
  const gutter = `${String(lines.length).length + 1}ch`;
  const heatCount = useMemo(() => (heatToggle ? lines.filter(isHeatLine).length : 0), [heatToggle, lines]);

  return (
    <div className="space-y-2">
      {note && (
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Info className="size-3.5 shrink-0" aria-hidden />
          {note}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-48 flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Enter") return;
              e.preventDefault();
              step(e.shiftKey ? -1 : 1);
            }}
            placeholder="Search this file"
            aria-label="Search this file. Enter for next, Shift+Enter for previous."
            className="h-11 pl-8 font-mono text-xs md:h-8"
          />
        </div>
        <span className="min-w-24 text-xs text-muted-foreground tabular-nums" aria-live="polite">
          {q ? (matchRows.length ? `${Math.min(current, matchRows.length - 1) + 1} of ${matching.length} lines` : "No matches") : `${visible.length} lines`}
        </span>
        <Button variant="outline" size="icon" className="size-11 md:size-8" onClick={() => step(-1)} disabled={!matchRows.length} aria-label="Previous match">
          <ChevronUp aria-hidden />
        </Button>
        <Button variant="outline" size="icon" className="size-11 md:size-8" onClick={() => step(1)} disabled={!matchRows.length} aria-label="Next match">
          <ChevronDown aria-hidden />
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <Toggle label="Only matching lines" checked={onlyMatching} onChange={setOnlyMatching} />
        {heatToggle && <Toggle label={`Hide heat lines (${heatCount})`} checked={hideHeat} onChange={setHideHeat} />}
        <Toggle label="Wrap lines" checked={wrap} onChange={setWrap} />
        <div className="ml-auto flex gap-2">
          <Button variant="outline" size="sm" className="h-11 md:h-8" onClick={copy}>
            <Copy aria-hidden />
            Copy
          </Button>
          {onClose && (
            <Button variant="outline" size="sm" className="h-11 md:h-8" onClick={onClose}>
              Close
            </Button>
          )}
        </div>
      </div>
      {/* As tall as the text, up to 60vh (+2: the border). */}
      <div
        ref={parentRef}
        className="max-h-[60vh] min-h-10 overflow-auto rounded-md border bg-muted/40 font-mono text-xs leading-[1.6]"
        style={{ height: virtualizer.getTotalSize() + 2 }}
        tabIndex={0}
        aria-label="File text"
      >
        <div className={cn("relative", !wrap && "min-w-max")} style={{ height: virtualizer.getTotalSize() }}>
          {virtualizer.getVirtualItems().map((row) => {
            const { n, line } = shown[row.index]!;
            const isCurrent = row.index === currentRow;
            return (
              <div
                key={row.key}
                data-index={row.index}
                ref={virtualizer.measureElement}
                className={cn("absolute top-0 left-0 flex min-w-full", wrap ? "w-full" : "w-max", isCurrent && "bg-accent outline outline-1 -outline-offset-1 outline-ring")}
                style={{ transform: `translateY(${row.start}px)` }}
              >
                <span
                  className={cn("sticky left-0 shrink-0 border-r bg-muted pr-2 text-right text-muted-foreground select-none", isCurrent && "font-bold text-foreground")}
                  style={{ width: gutter }}
                  aria-hidden
                >
                  {n}
                </span>
                <span className={cn("min-w-0 pl-2", wrap ? "break-all whitespace-pre-wrap" : "whitespace-pre")}>
                  <HighlightedText text={line} query={deferredQuery} />
                </span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

export function ViewButton({ open, pending, onClick, label }: { open: boolean; pending?: boolean; onClick: () => void; label: string }) {
  return (
    <Button variant="outline" size="sm" className="h-11 md:h-8" onClick={onClick} disabled={pending} aria-expanded={open} aria-label={`${open ? "Hide" : "View"} ${label}`}>
      <Eye aria-hidden />
      {open ? "Hide" : "View"}
    </Button>
  );
}

/** A list row with a View button that loads the text and opens it under the row. */
export function ViewableRow({
  label,
  load,
  download,
  viewer,
  children,
}: {
  label: string;
  load: () => Promise<DataResult<string>>;
  download: React.ReactNode;
  viewer?: TextPanelOptions;
  children: React.ReactNode;
}) {
  const [text, setText] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const close = () => setText(null);
  const view = () => {
    if (text !== null) return close();
    startTransition(async () => {
      const { data, error } = await load();
      if (data === null) {
        toast.error(error ?? "Couldn't show that file. Try again.");
        return;
      }
      setText(data);
    });
  };
  return (
    <li className="px-3 py-2">
      <Collapsible open={text !== null} onOpenChange={(open) => !open && close()}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          {children}
          <div className="flex flex-wrap gap-2">
            <ViewButton open={text !== null} pending={pending} onClick={view} label={label} />
            {download}
          </div>
        </div>
        <CollapsibleContent className="pt-2">{text !== null && <TextPanel text={text} onClose={close} {...viewer} />}</CollapsibleContent>
      </Collapsible>
    </li>
  );
}
