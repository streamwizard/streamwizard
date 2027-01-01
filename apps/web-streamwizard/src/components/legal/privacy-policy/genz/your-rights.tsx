import Link from "next/link";
import { ContactLink } from "../contact-link";

export function GenZYourRights() {
  return (
    <section>
      <h2 className="text-2xl font-semibold mt-10 mb-4">
        6. ur rights (they&apos;re real, use them) ✊
      </h2>
      <p className="text-muted-foreground leading-relaxed mb-4">
        GDPR gives u actual rights and we have to honour them. here&apos;s the
        list:
      </p>
      <ul className="space-y-2 text-muted-foreground leading-relaxed list-disc list-inside">
        <li>
          <span className="text-foreground font-medium">Access</span> — ask us
          what data we have on u.
        </li>
        <li>
          <span className="text-foreground font-medium">Rectification</span> —
          something wrong? we fix it.
        </li>
        <li>
          <span className="text-foreground font-medium">Erasure</span> — the
          right to be forgotten. it&apos;s a thing. use it.
        </li>
        <li>
          <span className="text-foreground font-medium">Restriction</span> —
          tell us to chill on how we use ur data.
        </li>
        <li>
          <span className="text-foreground font-medium">Portability</span> —
          get ur data in a format u can actually use.
        </li>
        <li>
          <span className="text-foreground font-medium">Objection</span> —
          disagree with how we&apos;re processing ur data? say so.
        </li>
      </ul>
      <p className="text-muted-foreground leading-relaxed mt-4">
        email{" "}
        <ContactLink />{" "}
        to use any of these. we respond within 30 days. if we&apos;re being
        cooked about it u can also complain to the{" "}
        <Link
          href="https://www.autoriteitpersoonsgegevens.nl"
          target="_blank"
          rel="noopener noreferrer"
          className="text-foreground underline underline-offset-4 hover:text-muted-foreground transition-colors"
        >
          Autoriteit Persoonsgegevens ↗
        </Link>{" "}
        (Dutch data watchdog, they&apos;re based).
      </p>
      <p className="text-muted-foreground leading-relaxed mt-4">
        only know us from a streamer&apos;s Discord server and no
        StreamWizard account? same rights. undo the connection between
        Twitch and Discord urself on{" "}
        <Link
          href="/discord/link"
          rel="nofollow"
          className="text-foreground underline underline-offset-4 hover:text-muted-foreground transition-colors"
        >
          the page where u made it
        </Link>
        .
      </p>
      <p className="text-muted-foreground leading-relaxed mt-4">
        in a server with our bot,{" "}
        <span className="text-foreground font-medium">/privacy</span>{" "}
        shows what we keep about u there. u can delete ur numbers, stop the
        counting, and download what we have. no StreamWizard account needed,
        and only u see the answers. for tickets, a server u already left, or
        anything else: email us with ur Discord ID, or ask the streamer. we
        might ask u to show that the Discord account is urs.
      </p>
    </section>
  );
}
