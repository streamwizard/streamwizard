import Link from "next/link";
import { ArrowRight, Download, Hourglass } from "lucide-react";
import { CARD_SHELL, CardCover, CardFocusRing } from "@/components/public/cms/content-card";
import type { ContentCard } from "@/lib/cms/published";
import { getChallengeRelease } from "@/lib/minecraft/releases";
import { BetaBadge, LoaderBadge, MinecraftBadge } from "./challenge-badges";

// One challenge in the /minecraft-challenges grid and under "More
// challenges". Async: it shows whether there's a jar to download yet. The
// release list is fetched once and cached for every challenge, so a grid of
// these costs one GitHub request an hour, not one per card.

export async function ChallengeCard({ card, headingLevel = 2 }: { card: ContentCard; headingLevel?: 2 | 3 }) {
  const Heading = headingLevel === 2 ? "h2" : "h3";
  const challenge = card.challenge;
  const release = challenge?.releaseSlug ? await getChallengeRelease(challenge.releaseSlug) : null;
  return (
    <article className={CARD_SHELL}>
      <CardCover card={card} />
      <div className="flex flex-1 flex-col gap-3 p-5">
        {challenge && (
          <div className="flex flex-wrap items-center gap-2">
            <LoaderBadge loader={challenge.loader} />
            <MinecraftBadge version={challenge.minecraftVersion} />
          </div>
        )}
        <Heading className="text-lg font-semibold leading-snug tracking-tight text-balance">
          <Link href={card.path} className="after:absolute after:inset-0 focus-visible:outline-none">
            {card.title}
          </Link>
        </Heading>
        {card.excerpt && <p className="line-clamp-3 text-sm leading-6 text-muted-foreground">{card.excerpt}</p>}
        <div className="mt-auto flex items-center justify-between gap-3 pt-2 text-sm">
          {release ? (
            <span className="inline-flex items-center gap-1.5 text-foreground/85 tabular-nums">
              <Download aria-hidden className="size-4 text-muted-foreground dark:text-[var(--color-three)]" />
              Version {release.version}
              {release.prerelease && <BetaBadge className="ml-1" />}
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 text-muted-foreground">
              <Hourglass aria-hidden className="size-4" />
              Coming soon
            </span>
          )}
          <ArrowRight
            aria-hidden
            className="size-4 text-muted-foreground transition-transform duration-200 group-hover:translate-x-0.5 group-hover:text-foreground motion-reduce:transition-none"
          />
        </div>
      </div>
      <CardFocusRing />
    </article>
  );
}
