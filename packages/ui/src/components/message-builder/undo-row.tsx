"use client";

import { Undo2 } from "lucide-react";
import { DISCORD } from "./discord-styles";

/** Says what was just taken out of the message, until the next change. */
export function UndoRow({ text, onUndo }: { text: string; onUndo: () => void }) {
  return (
    <div role="status" className="flex items-center justify-between gap-3 rounded-[4px] border border-dashed px-3 py-1.5 text-sm" style={{ borderColor: DISCORD.line, color: DISCORD.muted }}>
      <span className="min-w-0 truncate">{text}</span>
      <button
        type="button"
        // The button that was pressed is gone, so the keyboard goes on from here.
        autoFocus
        onClick={onUndo}
        className="flex h-9 shrink-0 items-center gap-1.5 rounded px-2 font-medium text-white outline-none hover:underline focus-visible:ring-2 focus-visible:ring-[#5865f2] md:h-7"
      >
        <Undo2 className="size-4" />
        Undo
      </button>
    </div>
  );
}
