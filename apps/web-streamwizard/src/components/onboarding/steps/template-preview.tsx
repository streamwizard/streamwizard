import type { ReactNode } from "react";
import { CLIPS_TEMPLATE_SLUG } from "@/lib/onboarding/setup-steps";

// A tiny 16:9 sketch of what each starter puts on screen, laid out like the
// template itself, so the choice isn't between three names. Templates
// without a sketch, and the streamer's own overlay, get a plain frame.
// Positions are the template items' boxes as a percentage of 1920x1080.
export function TemplatePreview({ slug }: { slug: string }) {
  return (
    <span
      aria-hidden
      className="relative block aspect-video w-24 shrink-0 overflow-hidden rounded-md border border-white/10 bg-gradient-to-br from-zinc-800 to-zinc-950"
    >
      {slug === "starting-soon" && (
        <>
          <GlowBackdrop />
          <Pill className="left-[43%] top-[26%] h-[6%] w-[14%]" />
          <Bar className="left-[24%] top-[37%] h-[12%] w-[52%] bg-white/90" />
          <Bar className="left-[42%] top-[56%] h-[8%] w-[16%] bg-violet-200/70" />
          <span className="absolute inset-x-[5%] top-[87%] h-px bg-white/20" />
        </>
      )}
      {slug === "just-chatting" && (
        <>
          <GlowFrame className="inset-[18%_32%_22%_8%]" />
          <span className="absolute left-[72%] top-[18%] flex h-[60%] w-[24%] flex-col justify-end gap-[6%] rounded-[2px] bg-black/40 p-[3%]">
            <span className="h-[8%] w-[80%] rounded-[1px] bg-white/25" />
            <span className="h-[8%] w-[60%] rounded-[1px] bg-white/25" />
            <span className="h-[8%] w-[90%] rounded-[1px] bg-white/25" />
          </span>
          <span className="absolute left-[8%] right-[4%] top-[83%] grid h-[9%] grid-cols-4 gap-[1.5%]">
            <span className="rounded-[1px] border-l border-[#fe8bbb] bg-black/45" />
            <span className="rounded-[1px] border-l border-[#fe8bbb] bg-black/45" />
            <span className="rounded-[1px] border-l border-[#fe8bbb] bg-black/45" />
            <span className="rounded-[1px] border-l border-[#fe8bbb] bg-black/45" />
          </span>
          <Bar className="right-[4%] top-[6%] h-[6%] w-[10%] rounded-full bg-black/50" />
        </>
      )}
      {slug === CLIPS_TEMPLATE_SLUG && (
        <>
          <GlowBackdrop />
          <Pill className="left-[5%] top-[31%] h-[5%] w-[13%]" />
          <Bar className="left-[5%] top-[40%] h-[8%] w-[21%] bg-white/90" />
          <Bar className="left-[5%] top-[52%] h-[8%] w-[13%] bg-white/90" />
          <GlowFrame className="inset-[20%_5%_20%_35%]">
            <span className="absolute inset-0 bg-gradient-to-b from-sky-500/50 to-fuchsia-500/30" />
            <span className="absolute left-1/2 top-1/2 h-0 w-0 -translate-x-1/3 -translate-y-1/2 border-y-[4px] border-l-[7px] border-y-transparent border-l-white/80" />
          </GlowFrame>
        </>
      )}
    </span>
  );
}

function Bar({ className }: { className: string }) {
  return <span className={`absolute rounded-sm ${className}`} />;
}

/** The title tags: a purple-to-pink pill. */
function Pill({ className }: { className: string }) {
  return <span className={`absolute rounded-full bg-gradient-to-r from-[#9e7aff] to-[#fe8bbb] ${className}`} />;
}

/** The glow backdrop widget: soft purple, amber and pink glows on near-black. */
function GlowBackdrop() {
  return (
    <span className="absolute inset-0 bg-[#0c0a1d] bg-[radial-gradient(circle_at_18%_22%,rgba(124,92,255,0.6),transparent_45%),radial-gradient(circle_at_85%_90%,rgba(254,139,187,0.45),transparent_45%),radial-gradient(circle_at_55%_65%,rgba(255,189,122,0.25),transparent_40%)]" />
  );
}

/** The glow frame widget: a purple-to-amber border with a soft outer glow. */
function GlowFrame({ className, children }: { className: string; children?: ReactNode }) {
  return (
    <span
      className={`absolute overflow-hidden rounded-[2px] border border-[#fe8bbb] shadow-[0_0_6px_rgba(254,139,187,0.7)] ${className}`}
    >
      {children}
    </span>
  );
}
