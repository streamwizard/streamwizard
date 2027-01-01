export function GenZCookies() {
  return (
    <section>
      <h2 className="text-2xl font-semibold mt-10 mb-4">
        7. cookies &amp; browser storage 🍪
      </h2>
      <p className="text-muted-foreground leading-relaxed mb-4">
        here&apos;s what&apos;s living in ur browser:
      </p>
      <ul className="space-y-2 text-muted-foreground leading-relaxed list-disc list-inside">
        <li>
          <span className="text-foreground font-medium">auth cookies</span>{" "}
          (Supabase) — keeps u logged in. strictly necessary. turning these
          off breaks everything and that&apos;s on u.
        </li>
        <li>
          <span className="text-foreground font-medium">
            analytics storage
          </span>{" "}
          (PostHog) — not even a cookie. one local storage entry with a
          random device ID, only if u accepted. that&apos;s how we know
          it&apos;s u again next time. stays in ur browser, the ID travels in
          the request body to our own domain. declined? zero analytics
          storage, zero identifiers. fr.
        </li>
        <li>
          <span className="text-foreground font-medium">consent record</span>{" "}
          (PostHog) — one local storage entry that remembers if u said yes or
          no, so we don&apos;t ask every single time. saved either way. no
          identifier in it.
        </li>
        <li>
          <span className="text-foreground font-medium">preference cookie</span>{" "}
          (StreamWizard) — <code>sidebar_state</code> remembers if u collapsed
          the dashboard sidebar. 7 days. that&apos;s literally it.
        </li>
        <li>
          <span className="text-foreground font-medium">Discord cookies</span>{" "}
          (StreamWizard). strictly necessary. when u add our bot to a server,
          or connect or disconnect Twitch and Discord as a viewer, they
          remember for 10 minutes that it was u who started it, and which
          Discord and Twitch accounts Discord told us about.
        </li>
      </ul>
      <p className="text-muted-foreground leading-relaxed mt-4">
        zero advertising cookies. zero remarketing. zero PostHog cookies,
        period. zero selling ur attention to randos. that&apos;s loser
        behavior ngl. wanna un-consent? cookie settings in the footer, one
        click, we ask again.
      </p>
    </section>
  );
}
