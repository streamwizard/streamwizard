import { DIAGNOSTICS_REF } from "@repo/schemas/live-diagnostics";

// A Live diagnostics reference id as staff type it: any case, with or without
// the dashes or the SWD prefix. Crockford base32 reads O as 0 and I, L as 1.

/** "swd 7k3m q9xa", "7K3MQ9XA" -> "SWD-7K3M-Q9XA"; null when it can't be a ref. */
export function normalizeDiagnosticsRef(input: string): string | null {
  const id = input
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, "")
    .replace(/^SWD/, "")
    .replaceAll("O", "0")
    .replace(/[IL]/g, "1");
  const ref = `SWD-${id.slice(0, 4)}-${id.slice(4)}`;
  return DIAGNOSTICS_REF.test(ref) ? ref : null;
}
