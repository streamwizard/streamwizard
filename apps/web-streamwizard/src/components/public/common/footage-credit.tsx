import { TrackedLink } from "@/components/shared/tracked-link";
import { xpuduChannelLink } from "@/lib/constant";

/** The demos play xpudu's IRL streams. The credit sits with whatever shows the footage. */
export function FootageCredit({ section }: { section: string }) {
  return (
    <p className="mt-3 text-center font-mono text-[10px] uppercase tracking-widest text-muted-foreground">
      Real footage from{" "}
      <TrackedLink
        href={xpuduChannelLink}
        cta="xpudu_channel"
        section={section}
        target="_blank"
        rel="noopener noreferrer"
        className="text-foreground/80 transition-colors hover:text-foreground"
      >
        xpudu
      </TrackedLink>
      &apos;s IRL streams
    </p>
  );
}
