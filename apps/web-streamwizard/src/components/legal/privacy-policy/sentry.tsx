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
      <p className="text-muted-foreground leading-relaxed mb-4">
        The StreamWizard Live app for Android sends a report to Sentry by
        itself when it crashes or stops responding. It also counts how often
        the app is opened, so we know how many people a crash hits. A report
        holds what went wrong in the code and what the app did just before,
        the app version, phone model and Android version, your language, time
        zone and country, the state of the phone (such as battery, memory and
        type of network), which permissions the app has, and a random number
        for that installation. We don&apos;t add your name, email address or
        account, and the app takes out stream keys and locations before it
        sends a report. You can turn this off in the app, under Settings,
        Account, Send crash reports.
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
      <p className="text-muted-foreground leading-relaxed mb-4">
        the StreamWizard Live app for Android tells Sentry by itself when it
        crashes or freezes. it also counts how often the app is opened, so we
        know how many ppl a crash hits. what&apos;s in there: what broke in
        the code + what the app did just before, app version, phone model +
        Android version, ur language, time zone and country, how the phone
        was doing (battery, memory, type of network), which permissions the
        app has, and a random number for that install. we don&apos;t add ur
        name, email or account, and the app takes out stream keys + locations
        before it sends anything. not ur thing? turn it off in the app:
        Settings, Account, Send crash reports.
      </p>
    </>
  );
}
