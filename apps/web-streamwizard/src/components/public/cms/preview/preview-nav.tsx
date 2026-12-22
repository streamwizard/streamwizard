"use client";

import { useState } from "react";
import Link from "next/link";
import { cn } from "@/lib/utils";

export interface PreviewNavProps {
  token: string;
  view: "page" | "sharing" | "live";
  /** Shown inside the editor, which has its own switch between them. */
  framed: boolean;
}

export function PreviewNav({ token, view, framed }: PreviewNavProps) {
  // Only the first request says it's for a frame. A refresh in place doesn't.
  const [inEditor] = useState(framed);
  if (inEditor) return null;
  const pages = [
    { id: "page", name: "The page", href: `/preview/${token}` },
    { id: "sharing", name: "Shared and in lists", href: `/preview/${token}/sharing` },
  ];
  return (
    <nav aria-label="Preview" className="flex gap-1">
      {pages.map(({ id, name, href }) => (
        <Link
          key={id}
          href={href}
          prefetch={false}
          aria-current={id === view ? "page" : undefined}
          className={cn(
            "rounded-md px-2 py-1.5 underline-offset-4",
            id === view ? "bg-amber-400/15 font-medium" : "underline hover:bg-amber-400/10",
          )}
        >
          {name}
        </Link>
      ))}
    </nav>
  );
}
