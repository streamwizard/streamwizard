import Link from "next/link";
import { ContactLink } from "../contact-link";

export function YourRights() {
  return (
    <section>
      <h2 className="text-2xl font-semibold mt-10 mb-4">
        6. Your Rights Under GDPR
      </h2>
      <p className="text-muted-foreground leading-relaxed mb-4">
        As a data subject under the GDPR you have the following rights:
      </p>
      <ul className="space-y-2 text-muted-foreground leading-relaxed list-disc list-inside">
        <li>
          <span className="text-foreground font-medium">Access</span> —
          request a copy of the personal data we hold about you.
        </li>
        <li>
          <span className="text-foreground font-medium">Rectification</span> —
          request correction of inaccurate data.
        </li>
        <li>
          <span className="text-foreground font-medium">Erasure</span> —
          request deletion of your personal data (&quot;right to be forgotten&quot;).
        </li>
        <li>
          <span className="text-foreground font-medium">Restriction</span> —
          request that we limit how we use your data.
        </li>
        <li>
          <span className="text-foreground font-medium">Portability</span> —
          receive your data in a structured, machine-readable format.
        </li>
        <li>
          <span className="text-foreground font-medium">Objection</span> —
          object to processing based on legitimate interest.
        </li>
      </ul>
      <p className="text-muted-foreground leading-relaxed mt-4">
        To exercise any of these rights, email{" "}
        <ContactLink />
        . We will respond within 30 days. You also have the right to lodge a
        complaint with a supervisory authority — in the Netherlands, the{" "}
        <Link
          href="https://www.autoriteitpersoonsgegevens.nl"
          target="_blank"
          rel="noopener noreferrer"
          className="text-foreground underline underline-offset-4 hover:text-muted-foreground transition-colors"
        >
          Autoriteit Persoonsgegevens ↗
        </Link>
        .
      </p>
      <p className="text-muted-foreground leading-relaxed mt-4">
        Do you only know us from a streamer&apos;s Discord server, and
        have no StreamWizard account? You have the same rights. You can
        undo the connection between Twitch and Discord yourself on{" "}
        <Link
          href="/discord/link"
          rel="nofollow"
          className="text-foreground underline underline-offset-4 hover:text-muted-foreground transition-colors"
        >
          the page where you made it
        </Link>
        .
      </p>
      <p className="text-muted-foreground leading-relaxed mt-4">
        In a server with our bot,{" "}
        <span className="text-foreground font-medium">/privacy</span>{" "}
        shows what we keep about you there. You can delete your numbers, stop
        the counting, and download what we have. You don&apos;t need a
        StreamWizard account for it, and only you see the answers. For
        tickets, for a server you already left, or for anything else, email us
        with your Discord ID, or ask the streamer. We may ask you to show that
        the Discord account is yours.
      </p>
    </section>
  );
}
