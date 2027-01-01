import { LEGAL_CONTACT_EMAIL } from "@/lib/public/legal";

export function ContactLink() {
  return (
    <a
      href={`mailto:${LEGAL_CONTACT_EMAIL}`}
      className="text-foreground underline underline-offset-4 hover:text-muted-foreground transition-colors"
    >
      {LEGAL_CONTACT_EMAIL}
    </a>
  );
}
