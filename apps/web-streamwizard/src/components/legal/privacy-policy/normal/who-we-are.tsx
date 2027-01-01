import { ContactLink } from "../contact-link";

export function WhoWeAre() {
  return (
    <section>
      <h2 className="text-2xl font-semibold mt-10 mb-4">1. Who We Are</h2>
      <p className="text-muted-foreground leading-relaxed">
        StreamWizard is a Twitch stream management tool that helps streamers
        organise clips, manage overlays, and interact with their audience. The
        service is operated by J. van der Wit and can be contacted at{" "}
        <ContactLink />
        . Our servers are hosted at Hetzner Online GmbH, Industriestr. 25,
        91710 Gunzenhausen, Germany.
      </p>
      <p className="text-muted-foreground leading-relaxed mt-4">
        Streamers can add our bot to their own Discord server. In that server
        the streamer decides what the bot does, such as which roles you get,
        what tickets are about and who answers them. We do that work for them.
        Connecting your Twitch account to your Discord account works the same
        everywhere, so we are responsible for that part. You can come to us
        with a question or a request in both cases.
      </p>
    </section>
  );
}
