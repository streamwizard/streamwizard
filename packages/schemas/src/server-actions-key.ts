import { z } from "zod";

/**
 * NEXT_SERVER_ACTIONS_ENCRYPTION_KEY: base64 of 16, 24 or 32 bytes, the AES key
 * sizes Next.js accepts. Make one with `openssl rand -base64 32`. For the env
 * schemas of the Next apps.
 */
const SERVER_ACTIONS_KEY_PATTERN = /^(?:[A-Za-z0-9+/]{22}==|[A-Za-z0-9+/]{32}|[A-Za-z0-9+/]{43}=)$/;

export const serverActionsKeySchema = z
  .string()
  .regex(SERVER_ACTIONS_KEY_PATTERN, "must be base64 of 16, 24 or 32 bytes (openssl rand -base64 32)");
