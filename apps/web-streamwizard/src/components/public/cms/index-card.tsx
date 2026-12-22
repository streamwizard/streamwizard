import type { ContentType } from "@repo/cms";
import { ChallengeCard } from "@/components/public/minecraft/challenge-card";
import type { ContentCard as Card } from "@/lib/cms/published";
import { ContentCard } from "./content-card";

const CARDS: Record<ContentType, typeof ContentCard | typeof ChallengeCard> = {
  blog: ContentCard,
  guide: ContentCard,
  challenge: ChallengeCard,
};

/** A post in a list, with the card of its type. */
export function IndexCard({ card }: { card: Card }) {
  const TypeCard = CARDS[card.type];
  return <TypeCard card={card} headingLevel={3} />;
}
