export function InternationalTransfers() {
  return (
    <section>
      <h2 className="text-2xl font-semibold mt-10 mb-4">
        8. International Data Transfers
      </h2>
      <p className="text-muted-foreground leading-relaxed mb-4">
        Most personal data is processed within the EU/EEA (Supabase EU region,
        Hetzner Germany, PostHog EU region). However, some data may be
        transferred outside the EEA:
      </p>
      <ul className="space-y-2 text-muted-foreground leading-relaxed list-disc list-inside mb-4">
        <li>
          <span className="text-foreground font-medium">
            PostHog Inc. (US)
          </span>{" "}
          — covered by a signed Data Processing Agreement, EU Standard
          Contractual Clauses (Module 2, Commission Decision 2021/914), and
          PostHog&apos;s self-certification under the EU-US Data Privacy Framework.
        </li>
        <li>
          <span className="text-foreground font-medium">
            Cloudflare, Inc. (US)
          </span>{" "}
          — covered by Cloudflare&apos;s Data Processing Addendum, which
          includes the EU Standard Contractual Clauses.
        </li>
        <li>
          <span className="text-foreground font-medium">Sentry (US)</span> —
          our error reports are stored in Sentry&apos;s EU region. Covered by
          a signed Data Processing Agreement, the EU-US Data Privacy
          Framework and, if that ends, the EU Standard Contractual Clauses.
        </li>
        <li>
          <span className="text-foreground font-medium">
            Twitch Interactive, Inc. (US)
          </span>{" "}
          — data shared as part of OAuth authentication is governed by
          Twitch&apos;s own Privacy Policy and their EU data transfer mechanisms.
        </li>
        <li>
          <span className="text-foreground font-medium">
            Discord Inc. (US)
          </span>{" "}
          — data shared through our Discord server and bot is governed by
          Discord&apos;s own Privacy Policy and their EU data transfer
          mechanisms.
        </li>
      </ul>
      <p className="text-muted-foreground leading-relaxed">
        We do not transfer personal data to any other countries outside the
        EEA without adequate safeguards in place.
      </p>
    </section>
  );
}
