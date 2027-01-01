/** What Sentry gets, for the privacy policy. */
export function SentryData() {
  return (
    <>
      <p className="text-muted-foreground leading-relaxed mb-4">
        We use Sentry to capture application errors. Error reports may contain
        your account ID, browser type, operating system, and the URL where the
        error occurred. No passwords or payment data are included in error
        reports. Errors in our Discord bot, and in what our site and servers
        do for it, can also hold the ID of a server, channel, message or
        ticket and your Discord user ID, but not the text of your messages. If
        you accept analytics, Sentry may also record a session replay of a
        visit where an error occurs, so we can see what led up to a bug.
        Replays mask all text and block images and video. If you decline, no
        replay is recorded.
      </p>
      <p className="text-muted-foreground leading-relaxed mb-4">
        For a small share of visits Sentry also measures how long our pages
        and requests take. Such a measurement holds the page, the time it took
        and the browser type, not your IP address or what you searched for.
      </p>
    </>
  );
}

export function GenZSentryData() {
  return (
    <>
      <p className="text-muted-foreground leading-relaxed mb-4">
        Sentry catches app errors. it might grab ur account ID, browser type,
        OS, and the URL that caused the chaos. no passwords, no payment info.
        just vibes and stack traces. errors in our Discord bot, and in what
        our site and servers do for it, can also hold the ID of a server,
        channel, message or ticket and ur Discord ID, but not the text of ur
        messages. said yes to cookies? Sentry might also record a replay of a
        visit where something breaks so we can see how the bug happened. all
        text is masked, images + video blocked. said no? zero replays.
      </p>
      <p className="text-muted-foreground leading-relaxed mb-4">
        for a small share of visits Sentry also times how long our pages and
        requests take. that holds the page, the time and ur browser type. not
        ur IP, not what u searched for.
      </p>
    </>
  );
}
