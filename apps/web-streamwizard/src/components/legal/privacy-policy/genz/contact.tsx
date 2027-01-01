import { ContactLink } from "../contact-link";

export function GenZContact() {
  return (
    <section>
      <h2 className="text-2xl font-semibold mt-10 mb-4">
        10. questions? concerns? just vibing? 💬
      </h2>
      <p className="text-muted-foreground leading-relaxed">
        slide into our inbox at{" "}
        <ContactLink />
        . we actually read these.
      </p>
    </section>
  );
}
