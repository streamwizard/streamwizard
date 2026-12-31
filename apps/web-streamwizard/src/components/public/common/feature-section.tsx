import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { SectionView } from "@/components/public/analytics/section-view";

/**
 * One section of a product page: an optional eyebrow, a heading, one line of
 * explanation, and whatever proves it. `section` is the analytics name, so it
 * stays the same when the words change.
 */
export function FeatureSection({
  section,
  id,
  eyebrow,
  title,
  lede,
  className,
  children,
}: {
  section: string;
  id?: string;
  eyebrow?: string;
  title: ReactNode;
  lede?: ReactNode;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <section id={id} className={cn("py-16 md:py-20", id && "scroll-mt-24", className)}>
      <SectionView section={section} className="container mx-auto px-4">
        <div className="mx-auto mb-10 max-w-2xl text-center md:mb-12">
          {eyebrow && <p className="mb-3 font-mono text-xs tracking-widest text-purple-300 uppercase">{eyebrow}</p>}
          <h2 className="text-3xl font-bold text-balance sm:text-4xl">{title}</h2>
          {lede && <p className="mx-auto mt-4 max-w-xl text-pretty text-muted-foreground">{lede}</p>}
        </div>
        {children}
      </SectionView>
    </section>
  );
}
