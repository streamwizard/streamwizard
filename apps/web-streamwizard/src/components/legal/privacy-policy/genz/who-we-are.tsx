import { ContactLink } from "../contact-link";

export function GenZWhoWeAre() {
  return (
    <section>
      <h2 className="text-2xl font-semibold mt-10 mb-4">
        1. who even are we 👀
      </h2>
      <p className="text-muted-foreground leading-relaxed">
        StreamWizard is a Twitch tool for streamers. run by J. van der Wit,
        servers living their best life in Germany (Hetzner). hit us up at{" "}
        <ContactLink />{" "}
        if u got beef (or just questions, that&apos;s fine too).
      </p>
      <p className="text-muted-foreground leading-relaxed mt-4">
        streamers can put our bot in their own Discord server. what it does
        there (which roles u get, what tickets are about, who answers them) is
        their call, we do the work for them. connecting ur Twitch to ur
        Discord works the same everywhere, so that one&apos;s on us. questions
        or requests? come to us for both.
      </p>
    </section>
  );
}
