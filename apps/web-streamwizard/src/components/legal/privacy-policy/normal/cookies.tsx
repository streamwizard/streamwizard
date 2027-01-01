export function Cookies() {
  return (
    <section>
      <h2 className="text-2xl font-semibold mt-10 mb-4">
        7. Cookies &amp; Browser Storage
      </h2>
      <p className="text-muted-foreground leading-relaxed mb-4">
        We use the following browser storage:
      </p>
      <ul className="space-y-2 text-muted-foreground leading-relaxed list-disc list-inside">
        <li>
          <span className="text-foreground font-medium">
            Authentication cookies
          </span>{" "}
          (Supabase) — strictly necessary to keep you signed in. These cannot
          be disabled without breaking the service.
        </li>
        <li>
          <span className="text-foreground font-medium">
            Analytics storage
          </span>{" "}
          (PostHog) — not a cookie: one entry in your browser&apos;s local
          storage holding a random device ID, only written if you accept
          analytics. It is how we recognise your browser on your next visit.
          It never leaves your browser as a cookie; analytics requests go to
          our own domain and carry the ID in the request body. If you
          decline, no analytics storage or identifier is written at all.
        </li>
        <li>
          <span className="text-foreground font-medium">Consent record</span>{" "}
          (PostHog) — one entry in your browser&apos;s local storage that
          remembers whether you accepted or declined analytics, so we do not
          ask on every visit. Stored either way you answer; it contains no
          identifier.
        </li>
        <li>
          <span className="text-foreground font-medium">
            Preference cookie
          </span>{" "}
          (StreamWizard) — <code>sidebar_state</code> remembers whether you
          collapsed the dashboard sidebar. Kept for 7 days, used for nothing
          else.
        </li>
        <li>
          <span className="text-foreground font-medium">Discord cookies</span>{" "}
          (StreamWizard). Strictly necessary. When you add our bot to a
          server, or connect or disconnect Twitch and Discord as a viewer,
          they remember for 10 minutes that it was you who started it, and
          which Discord and Twitch accounts Discord told us about.
        </li>
      </ul>
      <p className="text-muted-foreground leading-relaxed mt-4">
        We do not use advertising, remarketing, or third-party tracking
        cookies, and PostHog sets no cookies of its own. We honour the
        Global Privacy Control browser signal as a decline. Changed your
        mind about analytics? Cookie settings in the footer clears your
        choice and asks again.
      </p>
    </section>
  );
}
