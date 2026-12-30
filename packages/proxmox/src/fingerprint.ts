import { z } from "zod";

/** One spelling for comparing: lowercase, without colons. */
export const normalizeFingerprint = (value: string) => value.replaceAll(":", "").toLowerCase();

/**
 * The SHA-256 fingerprint of a server's certificate, as Proxmox and openssl
 * show it: 64 hex digits in any case, with or without colons between the pairs.
 */
export const certificateFingerprintSchema = z
  .string()
  .regex(/^[0-9a-f]{2}(:?[0-9a-f]{2}){31}$/i, "must be a SHA-256 fingerprint: 64 hex digits, colons allowed")
  .transform(normalizeFingerprint);
