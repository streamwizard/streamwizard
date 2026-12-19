import Image from "next/image";
import Link from "next/link";
import { ArrowLeft, ArrowUp } from "lucide-react";
import { contentIndexPath, pageOutline, type TocEntry } from "@repo/cms";
import { ArticleToc } from "@/components/public/cms/article-toc";
import type { ArticleData } from "@/components/public/cms/cms-article";
import { CMS_PROSE, CmsDocument, type ResolvedImage } from "@/components/public/cms/cms-document";
import { EmbedFrame } from "@/components/public/cms/embed-frame";
import type { ChallengeView } from "@/lib/cms/challenge";
import { LONG_DATE } from "@/lib/cms/published";
import type { ChallengeRelease } from "@/lib/minecraft/releases";
import { cn } from "@/lib/utils";
import { BetaBadge, LoaderBadge, MinecraftBadge } from "./challenge-badges";
import { ChallengeGallery } from "./challenge-gallery";
import { ChallengeRun } from "./challenge-run";
import { DownloadPanel } from "./download-panel";
import { CHALLENGE_ANCHORS as ANCHORS, SectionHeading } from "./section-heading";

// One Minecraft challenge, in two acts, with the download box and "On this
// page" in a sticky column on the right. Act one is what it's like: the
// video (or the cover), the CMS body with the rules, then screenshots. Act
// two, on a darker band, is for whoever runs it: quick start, commands,
// settings. The draft preview uses it too, through CmsArticle.

const RAIL_LINK =
  "inline-flex w-fit items-center gap-1.5 rounded-sm text-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring";

interface ChallengeArticleProps {
  data: ArticleData;
  challenge: ChallengeView;
  release: ChallengeRelease | null;
  resolveImage: (attrs: Record<string, unknown>) => ResolvedImage | null;
  parentHost: string;
}

export function ChallengeArticle({ data, challenge, release, resolveImage, parentHost }: ChallengeArticleProps) {
  const outline = pageOutline(data.body, []);
  const title = data.title || "Untitled";
  const toc: TocEntry[] = [
    ...outline.toc.filter((entry) => entry.level === 2),
    ...(challenge.gallery.length > 0 ? [{ level: 2, text: "Screenshots", anchor: ANCHORS.screenshots }] : []),
    { level: 2, text: "Run it on your server", anchor: ANCHORS.run },
    ...(challenge.commands.length > 0 ? [{ level: 3, text: "Commands", anchor: ANCHORS.commands }] : []),
    ...(challenge.settings.length > 0 ? [{ level: 3, text: "Settings", anchor: ANCHORS.settings }] : []),
  ];

  return (
    <article className="relative overflow-x-clip selection:bg-[var(--color-three)]/30">
      <div
        aria-hidden
        className="pointer-events-none absolute inset-x-0 top-0 h-[36rem] bg-[radial-gradient(60%_70%_at_20%_0%,color-mix(in_oklab,var(--color-three)_14%,transparent),transparent_70%)]"
      />
      <div className="relative mx-auto max-w-6xl px-4 pt-12 sm:px-6 sm:pt-16 lg:pt-20">
        <Link
          href={contentIndexPath("challenge")}
          className="inline-flex items-center gap-1.5 rounded-sm text-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring"
        >
          <ArrowLeft className="size-4" aria-hidden />
          All challenges
        </Link>

        {/*
          One grid for the whole page. DOM order is header, aside, content, so
          on a phone the download box comes right after the title. On wide
          screens the aside spans both rows and its inside sticks: the
          download box with "On this page" under it follows the scroll.
        */}
        <div className="mt-8 grid gap-10 pb-16 lg:grid-cols-[minmax(0,1fr)_21rem] lg:gap-x-14 lg:gap-y-12 lg:pb-24 xl:gap-x-20">
          <header className="min-w-0 lg:col-start-1 lg:row-start-1">
            <div className="flex flex-wrap items-center gap-2">
              <LoaderBadge loader={challenge.loader} />
              <MinecraftBadge version={challenge.minecraftVersion} />
              {release?.prerelease && <BetaBadge />}
            </div>
            <h1 className="mt-5 text-balance text-4xl font-semibold tracking-tight sm:text-5xl sm:leading-[1.05] lg:text-6xl">
              {title}
            </h1>
            {data.summary && (
              <p className="mt-6 max-w-2xl text-pretty text-lg leading-8 text-foreground/75 sm:text-xl sm:leading-9">
                {data.summary}
              </p>
            )}
            <p className="mt-6 flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted-foreground">
              <span>Free, by StreamWizard</span>
              {data.updatedAt && (
                <span>
                  Updated <time dateTime={data.updatedAt}>{LONG_DATE.format(new Date(data.updatedAt))}</time>
                </span>
              )}
            </p>
          </header>

          {/* z-10: Act two's band is painted after this in the DOM and would cover it. */}
          <aside className="relative z-10 lg:col-start-2 lg:row-span-2 lg:row-start-1">
            <div className="flex flex-col gap-8 lg:sticky lg:top-24 lg:max-h-[calc(100dvh-7rem)] lg:overflow-y-auto lg:pb-2">
              <DownloadPanel challenge={challenge} release={release} />
              <div className="hidden flex-col gap-6 px-1 lg:flex">
                <nav aria-label="On this page">
                  <p className="mb-3 text-sm font-medium text-foreground">On this page</p>
                  <ArticleToc entries={toc} track />
                </nav>
                <a href="#top" className={RAIL_LINK}>
                  <ArrowUp className="size-4" aria-hidden />
                  Back to top
                </a>
              </div>
            </div>
          </aside>

          <div className="min-w-0 space-y-16 lg:col-start-1 lg:row-start-2">
            {challenge.video ? (
              <EmbedFrame
                embed={challenge.video}
                parentHost={parentHost}
                title={`${title} video`}
                className="max-w-3xl rounded-2xl"
              />
            ) : (
              data.cover && (
                <figure className="max-w-3xl">
                  <div className="relative aspect-video overflow-hidden rounded-2xl border border-white/[0.08] bg-black">
                    <Image
                      src={data.cover.src}
                      alt={data.cover.alt}
                      fill
                      priority
                      sizes="(min-width: 1152px) 768px, 100vw"
                      className="object-cover"
                    />
                  </div>
                </figure>
              )
            )}

            <div data-cms-body className={cn("max-w-2xl [&>:first-child]:mt-0", CMS_PROSE)}>
              <CmsDocument
                doc={data.body}
                anchors={outline.bodyAnchors}
                resolveImage={resolveImage}
                parentHost={parentHost}
              />
            </div>

            {challenge.gallery.length > 0 && (
              <section aria-labelledby={ANCHORS.screenshots}>
                <SectionHeading id={ANCHORS.screenshots}>Screenshots</SectionHeading>
                <div className="mt-6">
                  <ChallengeGallery images={challenge.gallery} title={title} />
                </div>
              </section>
            )}

            <ChallengeRun challenge={challenge} />
          </div>
        </div>
      </div>
    </article>
  );
}
