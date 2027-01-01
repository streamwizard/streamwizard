import Link from "next/link";

export function GenZThirdParties() {
  return (
    <section>
      <h2 className="text-2xl font-semibold mt-10 mb-4">
        4. companies we fw (the trusted ones) 🤝
      </h2>
      <p className="text-muted-foreground leading-relaxed mb-4">
        we share data with these guys. the ones working for us have proper
        data processing agreements, Twitch and Discord go by their own
        privacy policies. no randos. no sketchy stuff.
      </p>
      <ul className="space-y-4 text-muted-foreground">
        <li>
          <span className="font-medium text-foreground">Supabase</span> — auth
          + database + the diagnostics files u send, chilling in the EU.{" "}
          <Link
            href="https://supabase.com/privacy"
            target="_blank"
            rel="noopener noreferrer"
            className="text-foreground underline underline-offset-4 hover:text-muted-foreground transition-colors"
          >
            their privacy policy ↗
          </Link>
        </li>
        <li>
          <span className="font-medium text-foreground">PostHog Inc.</span> —
          analytics + sending our emails. EU region (eu.i.posthog.com). they can
          process data in the US but it&apos;s covered by a signed DPA, Standard
          Contractual Clauses, and the EU-US Data Privacy Framework. we did
          the paperwork fr.{" "}
          <Link
            href="https://posthog.com/privacy"
            target="_blank"
            rel="noopener noreferrer"
            className="text-foreground underline underline-offset-4 hover:text-muted-foreground transition-colors"
          >
            their privacy policy ↗
          </Link>
        </li>
        <li>
          <span className="font-medium text-foreground">Sentry</span> —
          catches errors so we know when things go boom.{" "}
          <Link
            href="https://sentry.io/privacy/"
            target="_blank"
            rel="noopener noreferrer"
            className="text-foreground underline underline-offset-4 hover:text-muted-foreground transition-colors"
          >
            their privacy policy ↗
          </Link>
        </li>
        <li>
          <span className="font-medium text-foreground">
            Hetzner Online GmbH
          </span>{" "}
          — our German server landlords.{" "}
          <Link
            href="https://www.hetzner.com/legal/privacy-policy"
            target="_blank"
            rel="noopener noreferrer"
            className="text-foreground underline underline-offset-4 hover:text-muted-foreground transition-colors"
          >
            their privacy policy ↗
          </Link>
        </li>
        <li>
          <span className="font-medium text-foreground">
            Cloudflare, Inc.
          </span>{" "}
          — sits in front of our site, so it sees ur IP. also stores the
          files u upload + images from tickets, in our Discord and in
          streamers&apos; servers. before we change our database for an
          update, a locked (encrypted) backup goes there too, in the EU. gone
          after 14 days, and Cloudflare can&apos;t read it.{" "}
          <Link
            href="https://www.cloudflare.com/privacypolicy/"
            target="_blank"
            rel="noopener noreferrer"
            className="text-foreground underline underline-offset-4 hover:text-muted-foreground transition-colors"
          >
            their privacy policy ↗
          </Link>
        </li>
        <li>
          <span className="font-medium text-foreground">
            Twitch Interactive, Inc.
          </span>{" "}
          — OAuth login provider. ur Twitch usage is covered by Twitch&apos;s own
          policy, not ours. connected Discord as a viewer? then we ask
          Twitch if u follow, sub to, mod or are a VIP of a channel.{" "}
          <Link
            href="https://www.twitch.tv/p/en/legal/privacy-notice/"
            target="_blank"
            rel="noopener noreferrer"
            className="text-foreground underline underline-offset-4 hover:text-muted-foreground transition-colors"
          >
            their privacy policy ↗
          </Link>
        </li>
        <li>
          <span className="font-medium text-foreground">Discord Inc.</span> —
          our server + bot live there, and the bot is in the servers of
          streamers who added it too. link Discord and they tell us who u are.
          whatever our bot posts is stored by Discord too: go-live posts,
          clips and recaps with the name of who made a clip, planned streams,
          welcome messages, tickets, log entries, DMs, and what ur
          own workflows post there.{" "}
          <Link
            href="https://discord.com/privacy"
            target="_blank"
            rel="noopener noreferrer"
            className="text-foreground underline underline-offset-4 hover:text-muted-foreground transition-colors"
          >
            their privacy policy ↗
          </Link>
        </li>
      </ul>
    </section>
  );
}
