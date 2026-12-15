import { CLIPS_TEMPLATE_SLUG } from "@/lib/onboarding/setup-steps";

// A tiny 16:9 sketch of what each starter puts on screen, laid out like the
// template itself, so the choice isn't between three names. Templates
// without a sketch, and the streamer's own overlay, get a plain frame.
export function TemplatePreview({ slug }: { slug: string }) {
  return (
    <span
      aria-hidden
      className="relative block aspect-video w-24 shrink-0 overflow-hidden rounded-md border border-white/10 bg-gradient-to-br from-zinc-800 to-zinc-950"
    >
      {slug === "starting-soon" && (
        <>
          <Bar className="left-[24%] top-[32%] h-[12%] w-[52%] bg-white/90" />
          <Bar className="left-[37%] top-[49%] h-[8%] w-[26%] bg-white/60" />
          <Bar className="left-[42%] bottom-[7%] h-[5%] w-[16%] bg-white/40" />
        </>
      )}
      {slug === "just-chatting" && (
        <>
          <span className="absolute inset-[18%_32%_22%_8%] border border-[#9e7aff]/80" />
          <span className="absolute right-[4%] top-[18%] bottom-[22%] flex w-[23%] flex-col justify-end gap-[6%] p-[3%]">
            <span className="h-[9%] w-[80%] rounded-[1px] bg-white/25" />
            <span className="h-[9%] w-[60%] rounded-[1px] bg-white/25" />
            <span className="h-[9%] w-[90%] rounded-[1px] bg-white/25" />
          </span>
          <Bar className="bottom-[8%] left-[4%] h-[7%] w-[16%] bg-white/80" />
          <Bar className="right-[4%] top-[5%] h-[5%] w-[14%] bg-white/40" />
        </>
      )}
      {slug === CLIPS_TEMPLATE_SLUG && (
        <>
          <span className="absolute inset-0 bg-gradient-to-br from-purple-500/40 via-fuchsia-500/20 to-sky-500/30" />
          <span className="absolute left-1/2 top-1/2 h-0 w-0 -translate-x-1/3 -translate-y-1/2 border-y-[6px] border-l-[10px] border-y-transparent border-l-white/80" />
          <Bar className="left-[3%] top-[6%] h-[7%] w-[17%] bg-white/90" />
        </>
      )}
    </span>
  );
}

function Bar({ className }: { className: string }) {
  return <span className={`absolute rounded-sm ${className}`} />;
}
