import { z } from "zod";

// When the registration of a domain name ends, from the registry over RDAP: the
// public successor of WHOIS, no key needed. The registry limits how often one
// may ask, so ask once a day.

/** Every domain name we use. A new one that isn't a .org needs the RDAP server of its own registry. */
export const DOMAIN_NAMES = ["streamwizard.org"];

const ORG_REGISTRY = "https://rdap.publicinterestregistry.org/rdap/domain";

const answerSchema = z.object({ events: z.array(z.object({ eventAction: z.string(), eventDate: z.string() })) });

/** The end of the registration in ms, from the answer of the registry. Throws when it isn't in there. */
export function registrationEnd(answer: unknown): number {
  const { events } = answerSchema.parse(answer);
  const end = Date.parse(events.find((event) => event.eventAction === "expiration")?.eventDate ?? "");
  if (Number.isNaN(end)) throw new Error("The registry's answer has no expiration date");
  return end;
}

export async function readDomainExpiry(domain: string, timeoutMs: number): Promise<number> {
  const res = await fetch(`${ORG_REGISTRY}/${domain}`, { signal: AbortSignal.timeout(timeoutMs), cache: "no-store" });
  if (!res.ok) throw new Error(`The registry answered HTTP ${res.status}`);
  return registrationEnd(await res.json());
}
