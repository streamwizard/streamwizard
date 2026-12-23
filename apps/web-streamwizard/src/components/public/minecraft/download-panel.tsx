import { ArrowUpRight, Download, Hourglass } from "lucide-react";
import { FaGithub } from "react-icons/fa";
import { TrackedLink } from "@/components/shared/tracked-link";
import { CHALLENGES_REPO_URL, type ChallengeSummary, type ChallengeView } from "@/lib/cms/challenge";
import { formatBytes } from "@/lib/format";
import { LONG_DATE } from "@/lib/cms/published";
import { challengeReleasesUrl, type ChallengeRelease } from "@/lib/minecraft/releases";
import { cn } from "@/lib/utils";
import { BetaBadge } from "./challenge-badges";
import { BLOCK_BUTTON, BlockTile } from "./block-tile";

// The box next to a challenge's title: the newest jar from GitHub with a big
// download button, or "still smelting" while there's no release yet. Every
// challenge starts out in that second state, so it is a designed state, not
// an error. Links to Modrinth, Hangar and CurseForge show when the CMS has them.

const SECTION = "download_panel";
const HEADING_ID = "challenge-download";
/** The panel's id, for "jump to the download" links. */
export const DOWNLOAD_PANEL_ID = "download";

const LINK =
  "inline-flex items-center gap-1.5 rounded-sm text-sm text-muted-foreground transition-colors hover:text-foreground " +
  "focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring";

const PLATFORM_BUTTON =
  "inline-flex h-9 items-center gap-1.5 rounded-xs border border-foreground/[0.12] bg-foreground/[0.03] px-3 text-sm text-foreground/90 " +
  "transition-colors hover:border-foreground/[0.24] hover:bg-foreground/[0.07] hover:text-foreground " +
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

/** Three blocks stepping down from the corner. Decorative. */
function PixelStairs() {
  return (
    <svg
      aria-hidden
      viewBox="0 0 3 3"
      shapeRendering="crispEdges"
      className="pointer-events-none absolute right-0 top-0 size-9 text-[var(--color-three)]"
    >
      <rect x="0" width="3" height="1" fill="currentColor" opacity="0.18" />
      <rect x="1" y="1" width="2" height="1" fill="currentColor" opacity="0.32" />
      <rect x="2" y="2" width="1" height="1" fill="currentColor" opacity="0.55" />
    </svg>
  );
}

/** Every version of the challenge on GitHub, or the repo's releases when it has no slug yet. */
export function releasesUrl(challenge: Pick<ChallengeSummary, "releaseSlug">): string {
  return challenge.releaseSlug ? challengeReleasesUrl(challenge.releaseSlug) : `${CHALLENGES_REPO_URL}/releases`;
}

function Released({ challenge, release }: { challenge: ChallengeView; release: ChallengeRelease }) {
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <h2 id={HEADING_ID} className="text-2xl font-semibold tracking-tight tabular-nums">
          Version {release.version}
        </h2>
        {release.prerelease && <BetaBadge />}
      </div>
      <p className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-sm text-muted-foreground">
        <span>
          Released <time dateTime={release.publishedAt}>{LONG_DATE.format(new Date(release.publishedAt))}</time>
        </span>
        <span className="tabular-nums">{formatBytes(release.jar.size)}</span>
      </p>
      <TrackedLink
        href={release.jar.url}
        cta="challenge_download"
        section={SECTION}
        className={cn(BLOCK_BUTTON, "mt-6 h-12 w-full px-5 text-base")}
      >
        <Download aria-hidden className="size-5" />
        Download the jar
      </TrackedLink>
      <p className="mt-2 truncate text-center font-mono text-xs text-muted-foreground" title={release.jar.name}>
        {release.jar.name}
      </p>
      {release.prerelease && (
        <p className="mt-4 text-sm leading-6 text-muted-foreground">
          This is a beta. It works, but rules and settings can still change before the full release.
        </p>
      )}
      <TrackedLink
        href={releasesUrl(challenge)}
        cta="challenge_all_versions"
        section={SECTION}
        target="_blank"
        rel="noopener noreferrer"
        className={cn(LINK, "mt-5")}
      >
        <FaGithub aria-hidden className="size-4" />
        All versions on GitHub
        <ArrowUpRight aria-hidden className="size-3.5" />
      </TrackedLink>
    </>
  );
}

function ComingSoon({ challenge }: { challenge: ChallengeView }) {
  return (
    <>
      <div className="flex items-center gap-4">
        <BlockTile className="size-12 text-muted-foreground dark:text-[var(--color-three)]">
          <Hourglass aria-hidden className="size-5" />
        </BlockTile>
        <div>
          <h2 id={HEADING_ID} className="text-2xl font-semibold tracking-tight">
            Coming soon
          </h2>
          <p className="text-sm text-muted-foreground">No download yet</p>
        </div>
      </div>
      <p className="mt-5 text-sm leading-6 text-foreground/80">
        Still smelting. The jar shows up right here the moment the first version is out, and you can read the rules
        below in the meantime.
      </p>
      <TrackedLink
        href={releasesUrl(challenge)}
        cta="challenge_watch_releases"
        section={SECTION}
        target="_blank"
        rel="noopener noreferrer"
        className={cn(PLATFORM_BUTTON, "mt-6 h-11 w-full justify-center text-base")}
      >
        <FaGithub aria-hidden className="size-4" />
        Watch for it on GitHub
        <ArrowUpRight aria-hidden className="size-4 text-muted-foreground" />
      </TrackedLink>
    </>
  );
}

export function DownloadPanel({
  challenge,
  release,
  className,
}: {
  challenge: ChallengeView;
  release: ChallengeRelease | null;
  className?: string;
}) {
  return (
    <section
      id={DOWNLOAD_PANEL_ID}
      aria-labelledby={HEADING_ID}
      className={cn(
        "relative scroll-mt-24 overflow-hidden rounded-2xl border border-foreground/[0.1] bg-foreground/[0.03] p-6 sm:p-7",
        "bg-[radial-gradient(120%_80%_at_100%_0%,color-mix(in_oklab,var(--color-three)_12%,transparent),transparent_60%)]",
        className,
      )}
    >
      <PixelStairs />
      {release ? <Released challenge={challenge} release={release} /> : <ComingSoon challenge={challenge} />}

      {challenge.links.length > 0 && (
        <div className="mt-6 border-t border-foreground/[0.08] pt-5">
          <p className="text-sm text-muted-foreground">{release ? "Also on" : "Follow it on"}</p>
          <ul className="mt-3 flex flex-wrap gap-2">
            {challenge.links.map((link) => (
              <li key={link.kind}>
                <TrackedLink
                  href={link.url}
                  cta={`challenge_${link.kind}`}
                  section={SECTION}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={PLATFORM_BUTTON}
                >
                  {link.label}
                  <ArrowUpRight aria-hidden className="size-3.5 text-muted-foreground" />
                </TrackedLink>
              </li>
            ))}
          </ul>
        </div>
      )}
      <p className="mt-6 text-xs text-muted-foreground">Free and open source under MIT.</p>
    </section>
  );
}
