"use client";

import { inlineTextParts } from "@repo/cms";

// Block text as the public page draws it: `code`, [label](link) and
// {version} (inlineTextParts in @repo/cms). Links aren't clickable here, so a
// click in the editor never leaves the page; hover shows where they go.

export function InlinePreview({ text, vars }: { text: string; vars?: Record<string, string> }) {
  const parts = inlineTextParts(text, vars);
  return parts.map((part, index) =>
    part.code ? (
      <code key={index} className="rounded bg-muted px-1 py-0.5 font-mono text-[0.85em] text-foreground">
        {part.text}
      </code>
    ) : part.href ? (
      <span key={index} title={part.href} className="text-foreground underline underline-offset-2">
        {part.text}
      </span>
    ) : (
      <span key={index}>{part.text}</span>
    ),
  );
}
