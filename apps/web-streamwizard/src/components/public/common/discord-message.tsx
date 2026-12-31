import type { ReactNode } from "react";
import Image from "next/image";
import { cn } from "@/lib/utils";

/** A post of our bot, in Discord's own colors. A drawing: what looks like a button in it does nothing. */
export function DiscordMessage({ time, children }: { time?: string; children: ReactNode }) {
  return (
    <div className="flex gap-3 text-sm text-[#dbdee1]">
      <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-[#2b2d31]">
        <Image src="/logo.png" alt="" width={24} height={24} />
      </span>
      <div className="min-w-0 flex-1">
        <p>
          <span className="font-semibold text-white">StreamWizard</span>
          <span className="ml-2 rounded bg-[#5865F2] px-1.5 py-0.5 text-[10px] font-semibold text-white">APP</span>
          {time && <span className="ml-2 text-xs text-[#a5a9b1]">{time}</span>}
        </p>
        <div className="mt-1 space-y-2">{children}</div>
      </div>
    </div>
  );
}

/** The card in a post, with the purple edge. */
export function DiscordCard({ children }: { children: ReactNode }) {
  return <div className="max-w-md rounded-lg border-l-4 border-[#9e7aff] bg-[#2b2d31] p-4">{children}</div>;
}

export function DiscordFakeButton({ className, children }: { className?: string; children: ReactNode }) {
  return <span className={cn("inline-block rounded-md bg-[#4e5058] px-4 py-1.5 font-medium text-white", className)}>{children}</span>;
}
