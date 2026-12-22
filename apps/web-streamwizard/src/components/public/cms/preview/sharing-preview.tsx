import type { ReactNode } from "react";
import { SearchPreview } from "@repo/ui/components/search-preview";
import { ChallengeCard } from "@/components/public/minecraft/challenge-card";
import type { articleMeta, ContentCard as Card } from "@/lib/cms/published";
import { OG_SIZE } from "@/lib/seo/og-image";
import { ContentCard } from "../content-card";

interface SharingPreviewProps {
  card: Card;
  meta: ReturnType<typeof articleMeta>;
  /** The share card, drawn from the draft. */
  image: string;
  /** A social image was picked, but it can't be used. */
  unusableUpload: boolean;
}

/** A draft the way people meet it before they open it: in a list, as a pasted link and in search results. */
export function SharingPreview({ card, meta, image, unusableUpload }: SharingPreviewProps) {
  const IndexCard = card.type === "challenge" ? ChallengeCard : ContentCard;
  return (
    <div className="mx-auto max-w-6xl px-4 py-12 sm:px-6">
      <h1 className="text-3xl font-bold tracking-tight">Shared and in lists</h1>
      <p className="mt-2 text-muted-foreground">What people see of this post before they open it.</p>

      <div className="mt-10 grid items-start gap-x-10 gap-y-12 lg:grid-cols-2">
        <Spot title="In a list on the site">
          <div className="flex max-w-sm">
            <IndexCard card={card} headingLevel={3} />
          </div>
        </Spot>

        <div className="grid gap-12">
          <Spot title="As a link in a chat or post" note="Every app draws this a little differently.">
            <div className="max-w-lg overflow-hidden rounded-xl border border-border bg-muted/30">
              {/* eslint-disable-next-line @next/next/no-img-element -- drawn for this link on every load, so next/image must not keep a copy */}
              <img
                data-share-card
                src={image}
                alt="The image that goes with the link"
                {...OG_SIZE}
                className="h-auto w-full bg-muted"
              />
              <div className="space-y-1 p-4">
                <p className="text-xs text-muted-foreground">StreamWizard</p>
                <p className="font-semibold leading-snug">{meta.title || "Untitled"} – StreamWizard</p>
                {meta.description && <p className="line-clamp-2 text-sm text-muted-foreground">{meta.description}</p>}
              </div>
            </div>
            {unusableUpload && (
              <p className="max-w-lg text-sm text-amber-700 dark:text-amber-300">
                Links can&apos;t show the social image you picked, so they get this one. Pick a PNG or JPG to use your own.
              </p>
            )}
          </Spot>

          <Spot
            title="In search results"
            note={meta.noindex ? "Search engines are asked to leave this post out." : undefined}
          >
            <div className="max-w-lg">
              <SearchPreview title={meta.title} description={meta.description ?? ""} path={meta.path} />
            </div>
          </Spot>
        </div>
      </div>
    </div>
  );
}

function Spot({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <section className="space-y-3">
      <h2 className="text-lg font-semibold tracking-tight">{title}</h2>
      {note && <p className="text-sm text-muted-foreground">{note}</p>}
      {children}
    </section>
  );
}
