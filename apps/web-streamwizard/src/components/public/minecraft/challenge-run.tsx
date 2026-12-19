import { challengeSourceUrl } from "@repo/cms";
import { discordInviteLink } from "@/lib/constant";
import type { ChallengeView } from "@/lib/cms/challenge";
import { ChallengeCommands } from "./challenge-commands";
import { ChallengeQuickStart } from "./challenge-quick-start";
import { ChallengeSettings } from "./challenge-settings";
import { releasesUrl } from "./download-panel";
import { CHALLENGE_ANCHORS, SectionHeading } from "./section-heading";
import { TEXT_LINK } from "./styles";

// The second act of a challenge page, for whoever runs it: quick start,
// commands, settings. A darker band runs the full width of the window behind
// it (a pseudo-element, so the content stays in the main column and the
// sticky rail keeps working next to it). The article clips it sideways.

const BAND =
  "relative isolate mt-24 py-16 lg:py-20 " +
  "before:absolute before:inset-y-0 before:-inset-x-[100vw] before:-z-10 before:border-y before:border-white/[0.06] before:bg-black/40";

export function ChallengeRun({ challenge }: { challenge: ChallengeView }) {
  const sourceUrl = challenge.releaseSlug ? challengeSourceUrl(challenge.loader, challenge.releaseSlug) : null;
  return (
    <section aria-labelledby={CHALLENGE_ANCHORS.run} className={BAND}>
      <SectionHeading id={CHALLENGE_ANCHORS.run} size="act">
        Run it on your server
      </SectionHeading>
      <p className="mt-3 max-w-2xl text-muted-foreground">Three steps, then everything you can change.</p>
      <div className="mt-8">
        <ChallengeQuickStart
          loader={challenge.loader}
          minecraftVersion={challenge.minecraftVersion}
          notes={challenge.installNotes}
          releasesUrl={releasesUrl(challenge)}
        />
      </div>

      {challenge.commands.length > 0 && (
        <section aria-labelledby={CHALLENGE_ANCHORS.commands} className="mt-16">
          <SectionHeading id={CHALLENGE_ANCHORS.commands} as="h3">
            Commands
          </SectionHeading>
          <div className="mt-6">
            <ChallengeCommands commands={challenge.commands} loader={challenge.loader} />
          </div>
        </section>
      )}

      {challenge.settings.length > 0 && (
        <section aria-labelledby={CHALLENGE_ANCHORS.settings} className="mt-16">
          <SectionHeading id={CHALLENGE_ANCHORS.settings} as="h3">
            Settings
          </SectionHeading>
          <div className="mt-3">
            <ChallengeSettings groups={challenge.settings} sourceUrl={sourceUrl} />
          </div>
        </section>
      )}

      <p className="mt-14 text-sm leading-6 text-muted-foreground">
        Stuck?{" "}
        <a href={discordInviteLink} target="_blank" rel="noopener noreferrer" className={TEXT_LINK}>
          Ask in our Discord
        </a>{" "}
        and say which challenge and server you use.
      </p>
    </section>
  );
}
