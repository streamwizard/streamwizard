import Link from "next/link";

export function ThirdParties() {
  return (
    <section>
      <h2 className="text-2xl font-semibold mt-10 mb-4">
        4. Third-Party Processors
      </h2>
      <p className="text-muted-foreground leading-relaxed mb-4">
        We share data with the companies below. The ones that process it for
        us do so under a GDPR-compliant data processing agreement. Twitch and
        Discord handle it under their own privacy policies.
      </p>
      <ul className="space-y-4 text-muted-foreground">
        <li>
          <span className="font-medium text-foreground">Supabase</span> —
          authentication, database and the diagnostics files you send. Data is
          stored in the EU region.{" "}
          <Link
            href="https://supabase.com/privacy"
            target="_blank"
            rel="noopener noreferrer"
            className="text-foreground underline underline-offset-4 hover:text-muted-foreground transition-colors"
          >
            Privacy policy ↗
          </Link>
        </li>
        <li>
          <span className="font-medium text-foreground">PostHog Inc.</span> —
          product analytics and sending our emails. We use PostHog&apos;s EU region
          (eu.i.posthog.com). PostHog may process data outside the EEA
          including in the US; this is covered by a signed Data Processing
          Agreement, Standard Contractual Clauses (EU Commission Decision
          2021/914), and PostHog&apos;s participation in the EU-US Data Privacy
          Framework.{" "}
          <Link
            href="https://posthog.com/privacy"
            target="_blank"
            rel="noopener noreferrer"
            className="text-foreground underline underline-offset-4 hover:text-muted-foreground transition-colors"
          >
            Privacy policy ↗
          </Link>
        </li>
        <li>
          <span className="font-medium text-foreground">Sentry</span> — error
          and performance monitoring.{" "}
          <Link
            href="https://sentry.io/privacy/"
            target="_blank"
            rel="noopener noreferrer"
            className="text-foreground underline underline-offset-4 hover:text-muted-foreground transition-colors"
          >
            Privacy policy ↗
          </Link>
        </li>
        <li>
          <span className="font-medium text-foreground">
            Hetzner Online GmbH
          </span>{" "}
          — server hosting in Germany.{" "}
          <Link
            href="https://www.hetzner.com/legal/privacy-policy"
            target="_blank"
            rel="noopener noreferrer"
            className="text-foreground underline underline-offset-4 hover:text-muted-foreground transition-colors"
          >
            Privacy policy ↗
          </Link>
        </li>
        <li>
          <span className="font-medium text-foreground">
            Cloudflare, Inc.
          </span>{" "}
          — network and file storage. Traffic to StreamWizard passes through
          Cloudflare, so it sees your IP address. The files you upload
          and images from tickets, in our Discord server and in those of
          streamers, are stored there. Before we change our database for an
          update, we also store an encrypted backup of it there, in the EU. It
          is deleted after 14 days, and Cloudflare can&apos;t read it.{" "}
          <Link
            href="https://www.cloudflare.com/privacypolicy/"
            target="_blank"
            rel="noopener noreferrer"
            className="text-foreground underline underline-offset-4 hover:text-muted-foreground transition-colors"
          >
            Privacy policy ↗
          </Link>
        </li>
        <li>
          <span className="font-medium text-foreground">
            Twitch Interactive, Inc.
          </span>{" "}
          — OAuth authentication provider. Your use of Twitch is governed by
          Twitch&apos;s own privacy policy. If you connected Discord as a
          viewer, we ask Twitch if you follow, subscribe to, moderate or
          are a VIP of a channel.{" "}
          <Link
            href="https://www.twitch.tv/p/en/legal/privacy-notice/"
            target="_blank"
            rel="noopener noreferrer"
            className="text-foreground underline underline-offset-4 hover:text-muted-foreground transition-colors"
          >
            Privacy policy ↗
          </Link>
        </li>
        <li>
          <span className="font-medium text-foreground">Discord Inc.</span> —
          our Discord server, and our bot there and in the servers of
          streamers who added it. If you link Discord, Discord tells us who
          you are there. What our bot posts goes through Discord and is stored
          by it: go-live posts, clips and recaps with the name of who made a
          clip, planned streams, welcome messages, tickets, log entries,
          direct messages, and what your own workflows post to
          Discord.{" "}
          <Link
            href="https://discord.com/privacy"
            target="_blank"
            rel="noopener noreferrer"
            className="text-foreground underline underline-offset-4 hover:text-muted-foreground transition-colors"
          >
            Privacy policy ↗
          </Link>
        </li>
      </ul>
    </section>
  );
}
