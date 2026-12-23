import { z } from "zod";

// The node's "name" is used verbatim as its Linux hostname (see
// rest-api's /api/obs-nodes/claim handler, which passes it through
// slugifyHostname -- a no-op for strings that already satisfy this
// pattern). Enforcing the same RFC 1123 label rules at input time means
// what the admin types is exactly what install.sh sets on the machine,
// with no surprise transformation in between.
const hostnamePattern = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

/** True when a URL carries no sign-in details, query string or fragment. */
function isBaseAddress(value: string): boolean {
  if (/[?#]/.test(value) || !URL.canParse(value)) return false;
  const url = new URL(value);
  return url.username === "" && url.password === "";
}

export const obsNodeCapacitySchema = z.object({
  name: z
    .string()
    .min(1, "Name is required")
    .max(63, "Must be 63 characters or fewer")
    .regex(
      hostnamePattern,
      "Lowercase letters, numbers, and hyphens only -- can't start or end with a hyphen (this becomes the node's hostname)",
    ),
  // Optional: a blank field becomes null and the node fills it in itself
  // (http://<tailscale_ip>:3000) when it links. Set it here only to override
  // that, e.g. with a Cloudflare Tunnel hostname for browsers off the tailnet.
  // Callers append their own paths to it, so it is the node's base address:
  // http or https, a host, and an optional port and path.
  api_url: z.preprocess(
    (v) => (typeof v === "string" ? (v.trim() === "" ? null : v.trim()) : v),
    z
      .url({ protocol: /^https?$/, error: "Must be a valid http:// or https:// URL" })
      .max(2048, "Must be 2048 characters or fewer")
      .refine(isBaseAddress, "Use the node's address only: no username, password, query or fragment")
      .nullable(),
  ),
  max_instances: z.number().int().min(1, "Must be at least 1"),
});

export type ObsNodeCapacityInput = z.infer<typeof obsNodeCapacitySchema>;
