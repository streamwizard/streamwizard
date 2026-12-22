import { ArrowUpRight, Pickaxe } from "lucide-react";
import { FaGithub } from "react-icons/fa";
import { TrackedLink } from "@/components/shared/tracked-link";
import { CHALLENGES_REPO_URL } from "@/lib/cms/challenge";
import { discordInviteLink } from "@/lib/constant";
import { BlockTile } from "./block-tile";

// The last tile of the challenge grid: where the next one comes from, and
// where to pitch one. Keeps a short list from ending on an empty slot.

const LINK =
  "inline-flex items-center gap-1.5 rounded-sm text-sm font-medium text-foreground underline decoration-muted-foreground decoration-2 underline-offset-4 hover:decoration-foreground dark:decoration-[var(--color-three)] dark:hover:decoration-foreground focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring";

export function MoreComingTile() {
  return (
    <div className="flex h-full w-full flex-col justify-between gap-8 rounded-2xl border-2 border-dashed border-foreground/[0.1] p-6">
      <div>
        <BlockTile className="text-muted-foreground dark:text-[var(--color-three)]">
          <Pickaxe aria-hidden className="size-5" />
        </BlockTile>
        <h3 className="mt-5 text-lg font-semibold tracking-tight">More challenges on the way</h3>
        <p className="mt-2 text-sm leading-6 text-muted-foreground">
          Got a &ldquo;Minecraft, but&hellip;&rdquo; idea your chat would lose it over? Pitch it in Discord.
        </p>
      </div>
      <div className="flex flex-wrap gap-x-5 gap-y-2">
        <TrackedLink
          href={discordInviteLink}
          cta="pitch_challenge"
          section="more_challenges"
          target="_blank"
          rel="noopener noreferrer"
          className={LINK}
        >
          Pitch an idea
          <ArrowUpRight aria-hidden className="size-3.5" />
        </TrackedLink>
        <TrackedLink
          href={CHALLENGES_REPO_URL}
          cta="challenges_repo"
          section="more_challenges"
          target="_blank"
          rel="noopener noreferrer"
          className={LINK}
        >
          <FaGithub aria-hidden className="size-4" />
          Source code
        </TrackedLink>
      </div>
    </div>
  );
}
