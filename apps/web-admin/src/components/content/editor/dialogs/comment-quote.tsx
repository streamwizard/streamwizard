"use client";

import { useReducer } from "react";
import { cn } from "@/lib/utils";
import type { QuotePlace } from "@/lib/cms/editor/comment-quote";
import type { CommentQuote } from "@/schemas/cms-comments";

const LOOK = "line-clamp-6 border-l-2 pl-2 text-sm wrap-anywhere whitespace-pre-line text-muted-foreground";

const WHY_NOT = {
  gone: "This text isn't in the post anymore.",
  unclear: "Can't tell where this is now: the text around it changed, or the post says it more than once.",
} satisfies Record<Extract<QuotePlace, { found: false }>["why"], string>;

/** The text a comment is about. */
export function QuotedText({ quote, className }: { quote: CommentQuote; className?: string }) {
  return (
    <span className={cn(LOOK, className)}>
      {quote.text}
      {quote.cut && "…"}
    </span>
  );
}

/** The same with a comment that was sent: it goes to the text, or says why it can't. */
export function QuoteLink({
  quote,
  anchor,
  find,
  onShow,
}: {
  quote: CommentQuote;
  /** The heading it was under. */
  anchor: string | null;
  find: (quote: CommentQuote, anchor: string | null) => QuotePlace;
  onShow: () => void;
}) {
  // The post can change under an open sheet, so a press looks again.
  const [, lookAgain] = useReducer((count: number) => count + 1, 0);
  const place = find(quote, anchor);

  if (!place.found) {
    return (
      <div className="space-y-1">
        <blockquote>
          <QuotedText quote={quote} />
        </blockquote>
        <p className="text-xs text-muted-foreground">{WHY_NOT[place.why]}</p>
      </div>
    );
  }
  return (
    <button
      type="button"
      className="block w-full space-y-1 rounded-sm text-left hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
      onClick={() => (find(quote, anchor).found ? onShow() : lookAgain())}
    >
      <QuotedText quote={quote} className="border-primary text-foreground" />
      <span className="block text-xs text-muted-foreground underline underline-offset-2">Show in the text</span>
    </button>
  );
}
