export function GenZInternationalTransfers() {
  return (
    <section>
      <h2 className="text-2xl font-semibold mt-10 mb-4">
        8. data leaving the EU 🌍
      </h2>
      <p className="text-muted-foreground leading-relaxed mb-4">
        mostly ur data stays in the EU. but five companies process stuff in the
        US:
      </p>
      <ul className="space-y-2 text-muted-foreground leading-relaxed list-disc list-inside mb-4">
        <li>
          <span className="text-foreground font-medium">PostHog (US)</span> —
          covered by signed DPA + EU Standard Contractual Clauses (Module 2,
          Decision 2021/914) + EU-US Data Privacy Framework. we did the legal
          homework.
        </li>
        <li>
          <span className="text-foreground font-medium">Cloudflare (US)</span>{" "}
          — covered by their Data Processing Addendum + EU Standard
          Contractual Clauses.
        </li>
        <li>
          <span className="text-foreground font-medium">Sentry (US)</span> —
          our error reports sit in their EU region. signed DPA + EU-US Data
          Privacy Framework, with the EU Standard Contractual Clauses as
          backup.
        </li>
        <li>
          <span className="text-foreground font-medium">Twitch (US)</span> —
          their OAuth, their rules. covered by Twitch&apos;s own EU transfer
          mechanisms.
        </li>
        <li>
          <span className="text-foreground font-medium">Discord (US)</span> —
          same deal: their app, their rules, their own EU transfer mechanisms.
        </li>
      </ul>
      <p className="text-muted-foreground leading-relaxed">
        nobody else gets ur data outside the EEA. fr.
      </p>
    </section>
  );
}
