import { ChallengeCard } from "@/components/public/minecraft/challenge-card";
import { CmsArticle, type CmsArticleProps } from "./cms-article";
import { ContentCard } from "./content-card";

// A post's page from the title to the related posts: what the live page and
// the draft preview both show.

export function ContentArticle(props: CmsArticleProps) {
  const { related, challenge } = props.data;
  const Card = challenge ? ChallengeCard : ContentCard;
  return (
    <>
      <CmsArticle {...props} />
      {related.length > 0 && (
        <section aria-labelledby="related-heading" className="mx-auto max-w-6xl px-4 pb-24 sm:px-6">
          <h2 id="related-heading" className="border-t border-border pt-12 text-2xl font-semibold tracking-tight">
            {challenge ? "More challenges" : "Read next"}
          </h2>
          <ul className="mt-8 grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
            {related.map((item) => (
              <li key={item.id} className="flex">
                <Card card={item} headingLevel={3} />
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
