import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { SectionView } from "@/components/public/analytics/section-view";
import { CheckItem } from "@/components/public/common/check-item";
import { Reveal } from "@/components/public/common/reveal";

/** Words on one side, the thing they are about on the other. On a phone the words come first. */
export function SplitSection({
  section,
  title,
  lede,
  points = [],
  visual,
  flip = false,
  children,
}: {
  section: string;
  title: ReactNode;
  lede: ReactNode;
  points?: readonly ReactNode[];
  visual: ReactNode;
  /** The visual on the left. */
  flip?: boolean;
  children?: ReactNode;
}) {
  return (
    <section className="py-16 md:py-20">
      <SectionView section={section} className="container mx-auto px-4">
        <div className="mx-auto grid max-w-6xl grid-cols-1 items-center gap-10 lg:grid-cols-2 lg:gap-16">
          <Reveal direction={flip ? "right" : "left"} className={cn("min-w-0", flip && "lg:order-2")}>
            <h2 className="text-3xl font-bold text-balance sm:text-4xl">{title}</h2>
            <p className="mt-4 text-pretty text-muted-foreground">{lede}</p>
            {points.length > 0 && (
              <ul className="mt-6 space-y-3">
                {points.map((point, index) => (
                  <CheckItem key={index}>{point}</CheckItem>
                ))}
              </ul>
            )}
            {children}
          </Reveal>
          <Reveal direction={flip ? "left" : "right"} className="min-w-0">
            {visual}
          </Reveal>
        </div>
      </SectionView>
    </section>
  );
}
