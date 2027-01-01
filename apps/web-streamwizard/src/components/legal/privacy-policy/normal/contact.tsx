import { ContactLink } from "../contact-link";

export function Contact() {
  return (
    <section>
      <h2 className="text-2xl font-semibold mt-10 mb-4">10. Contact</h2>
      <p className="text-muted-foreground leading-relaxed">
        For any privacy-related questions or to exercise your GDPR rights,
        contact us at{" "}
        <ContactLink />
        .
      </p>
    </section>
  );
}
