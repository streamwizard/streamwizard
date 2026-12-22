"use client";

import { useEffect, useState } from "react";
import { Check, Copy, X } from "lucide-react";
import { commandCopyText } from "@/lib/minecraft/commands";
import { cn } from "@/lib/utils";

// A small square button that puts a command on the clipboard, up to its first
// placeholder: "/challenge skip [letter]" copies "/challenge skip ". The icon
// turns into a check for a moment, and a status line tells screen readers.

type CopyState = "idle" | "copied" | "failed";

const RESET_MS = 2000;

const MESSAGES: Record<CopyState, string> = {
  idle: "",
  copied: "Copied",
  failed: "Couldn't copy. Select the text instead.",
};

export function CopyCommandButton({ command, className }: { command: string; className?: string }) {
  const [state, setState] = useState<CopyState>("idle");
  const text = commandCopyText(command);
  const label = `Copy ${text.trim()}`;

  useEffect(() => {
    if (state === "idle") return;
    const timer = setTimeout(() => setState("idle"), RESET_MS);
    return () => clearTimeout(timer);
  }, [state]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setState("copied");
    } catch {
      setState("failed");
    }
  }

  const Icon = state === "copied" ? Check : state === "failed" ? X : Copy;
  return (
    <>
      <button
        type="button"
        onClick={copy}
        aria-label={label}
        title={label}
        className={cn(
          "grid size-9 shrink-0 place-items-center rounded-xs text-muted-foreground transition-colors",
          "hover:bg-foreground/[0.08] hover:text-foreground active:translate-y-px",
          "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
          state === "copied" && "text-foreground dark:text-[var(--color-three)] dark:hover:text-[var(--color-three)]",
          className,
        )}
      >
        <Icon aria-hidden className="size-4" />
      </button>
      <span role="status" className="sr-only">
        {MESSAGES[state]}
      </span>
    </>
  );
}
