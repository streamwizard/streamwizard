import axios from "axios";

/**
 * Whether a failed user token refresh is final: Twitch answered 400 or 401
 * (invalid_grant: revoked, password changed), or there's no refresh token at
 * all. Only a new sign-in helps then. Anything else (5xx, network) may work on
 * the next try.
 */
export function isRefreshRefused(error: unknown): boolean {
  const status = axios.isAxiosError(error) ? error.response?.status : undefined;
  if (status === 400 || status === 401) return true;
  return error instanceof Error && /No refresh token/i.test(error.message);
}
