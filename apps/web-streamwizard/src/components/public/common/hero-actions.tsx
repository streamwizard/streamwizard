import type { ReactNode } from "react";
import { FaDiscord } from "react-icons/fa";
import { TrackedLink } from "@/components/shared/tracked-link";
import TwitchLogin from "@/components/shared/twitch/twitch-login";
import { discordInviteLink } from "@/lib/constant";

/** For what can't be used yet: the one real next step is our Discord. */
export function DiscordButton({ cta, section, children }: { cta: string; section: string; children: ReactNode }) {
  return (
    <TrackedLink
      href={discordInviteLink}
      cta={cta}
      section={section}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex h-10 items-center gap-2 rounded-md bg-primary px-6 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
    >
      <FaDiscord className="size-4" aria-hidden="true" />
      {children}
    </TrackedLink>
  );
}

/** The buttons under a product page's headline: the main one, and a quieter one that stays on the page. */
export function HeroActions({
  main,
  second,
  note,
}: {
  main: { redirect: string; source: string } | { discord: string; label: string };
  second: { label: string; href: string; cta: string };
  note?: ReactNode;
}) {
  return (
    <div className="container mx-auto mt-8 px-4 text-center">
      <div className="flex flex-wrap items-center justify-center gap-3">
        {"redirect" in main ? (
          <TwitchLogin redirect={main.redirect} text="Connect Twitch" variant="default" size="lg" source={main.source} />
        ) : (
          <DiscordButton cta={main.discord} section="hero">
            {main.label}
          </DiscordButton>
        )}
        <TrackedLink
          href={second.href}
          cta={second.cta}
          section="hero"
          className="inline-flex h-10 items-center rounded-md border border-border px-6 text-sm font-medium text-foreground transition-colors hover:bg-accent"
        >
          {second.label}
        </TrackedLink>
      </div>
      {note && <p className="mx-auto mt-4 max-w-xl text-sm text-muted-foreground">{note}</p>}
    </div>
  );
}
