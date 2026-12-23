import { supabase } from "@repo/supabase";
import {
  getChannelAccessToken,
  getNewerChannelAccessToken,
  getStoredChannelTokens,
  getTwitchAppToken,
  type StoredChannelTokens,
  storeRefreshedChannelTokens,
  updateTwitchAppToken,
} from "@repo/supabase/queries/twitch/tokens";
import { markTwitchLoginRefused } from "@repo/supabase/queries/twitch/login-refused";
import { reportBroadcasterError } from "@repo/supabase/queries/users/broadcaster-error";
import { trackTwitchApiRequest, normalizeEndpoint } from "@repo/metrics";
import { describeError } from "@repo/sentry/safe-error";
import type { AxiosError, AxiosInstance, AxiosResponse, InternalAxiosRequestConfig } from "axios";
import axios from "axios";
import { isLoginRefused, isRefreshRefused } from "./refresh-refused";
import { logTokenRefreshFailure } from "./token-refresh-log";
import { rateLimitMessage, rateLimitRetryDelay, ratelimitRemaining, warnRateLimited } from "./rate-limit";

/** Body of Twitch's POST /oauth2/token refresh response. */
type RefreshTwitchTokenResponse = {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  scope: string[];
  token_type: string;
};

/** Twitch answers within a second or two. Without a limit a call that hangs keeps its caller waiting for good. */
export const REQUEST_TIMEOUT_MS = 15_000;

/** How long another process gets to store the login it just renewed. */
const STORE_WAIT_MS = 1_000;

const TWITCH_TOKEN_URL = "https://id.twitch.tv/oauth2/token";

/**
 * The form body of a token request: the client id and secret plus the grant's
 * own fields. Token requests carry everything in the body, so the URL is the
 * same for every request and holds no credential.
 */
function tokenRequestBody(grant: Record<string, string>): URLSearchParams {
  return new URLSearchParams({
    client_id: process.env.TWITCH_CLIENT_ID ?? "",
    client_secret: process.env.TWITCH_CLIENT_SECRET ?? "",
    ...grant,
  });
}

type RetryConfig = InternalAxiosRequestConfig & { __retryCount?: number; __rateLimitRetried?: boolean };
type Headers = Record<string, unknown>;

export abstract class TwitchApiBaseClient {
  private readonly MAX_RETRIES = 2;
  /**
   * One refresh per broadcaster at a time, across every client instance.
   * Parallel 401s (a burst of requests on an expired token) would each read
   * the same refresh token, and Twitch rotates it on use: the second refresh
   * fails with invalid_grant and logs a false "token dead" event.
   */
  private static readonly refreshInFlight = new Map<string, Promise<string | null>>();
  /** Same for the app token: N conduit shards binding at boot would each mint one. */
  private static appRefreshInFlight: Promise<string | null> | null = null;
  protected broadcaster_id: string | null = null;

  constructor(broadcaster_id: string | null = null) {
    this.broadcaster_id = broadcaster_id;
  }

  protected clientApi(): AxiosInstance {
    const api = axios.create({
      baseURL: "https://api.twitch.tv/helix",
      timeout: REQUEST_TIMEOUT_MS,
    });
    this.clientInterceptor(api);
    return api;
  }

  // This interceptor is used to intercept the request and add the token to the request
  protected clientInterceptor(api: AxiosInstance): void {
    api.interceptors.request.use(
      async (config: InternalAxiosRequestConfig) => {
        if (!this.broadcaster_id) {
          throw new Error("Broadcaster ID is required in Twitch client interceptor");
        }

        // Maybe we should redis cache for caching the token?
        const token = await getChannelAccessToken(this.broadcaster_id);

        config.headers["Client-Id"] = process.env.TWITCH_CLIENT_ID;
        config.headers["Content-Type"] = "application/json";
        config.headers["Authorization"] = `Bearer ${token}`;

        return config;
      },
      (error) => Promise.reject(error),
    );

    // This interceptor is used to intercept the response and check if the token is expired and refresh it if it is
    api.interceptors.response.use(
      (response: AxiosResponse) => {
        // Track successful request (sync, never throws)
        try {
          trackTwitchApiRequest(
            response.config.method?.toUpperCase() || "UNKNOWN",
            normalizeEndpoint(response.config.url || ""),
            String(response.status),
            "twitch-client",
            ratelimitRemaining(response.headers as Headers),
          );
        } catch {}
        return response;
      },
      async (error: AxiosError) => {
        const config = error.config as RetryConfig;
        if (!config) return Promise.reject(error);

        const statusCode = error.response?.status;
        // A 401 for a scope the token was never granted won't be fixed by a
        // refresh (the new token keeps the old scopes), so fail it straight away.
        const message = (error.response?.data as { message?: unknown } | undefined)?.message;
        const currentRetryCount =
          typeof message === "string" && message.startsWith("Missing scope")
            ? this.MAX_RETRIES
            : config.__retryCount || 0;

        // Track error request (sync, never throws) - only on final failure
        if (!(statusCode === 401 && currentRetryCount < this.MAX_RETRIES)) {
          try {
            trackTwitchApiRequest(
              config.method?.toUpperCase() || "UNKNOWN",
              normalizeEndpoint(config.url || ""),
              statusCode ? String(statusCode) : "ERROR",
              "twitch-client",
              ratelimitRemaining(error.response?.headers as Headers | undefined),
            );
          } catch {}
        }

        const rateLimitRetry = this.handleRateLimit(api, error, config, "twitch-client");
        if (rateLimitRetry) return rateLimitRetry;

        if (statusCode === 401 && currentRetryCount < this.MAX_RETRIES) {
          config.__retryCount = currentRetryCount + 1;
          try {
            if (!this.broadcaster_id) {
              throw new Error("Broadcaster ID is required in Twitch client interceptor");
            }
            console.debug("🔄 Token expired, attempting to refresh for broadcaster:", this.broadcaster_id);
            const newToken = await this.refreshUserToken(this.broadcaster_id);
            if (!newToken) {
              return Promise.reject(error);
            }
            config.headers = config.headers || {};
            config.headers["Authorization"] = `Bearer ${newToken}`;
            console.debug("✅ Token refreshed, retrying request");
            return api(config);
          } catch (refreshError) {
            console.error(`[twitch-api] user token refresh failed: ${describeError(refreshError)}`);
            // A login that is gone for good is this request's own 401. The token
            // request's 400 would read as Twitch refusing what was asked. A
            // refresh that may work later keeps its own error, so callers retry.
            return Promise.reject(isRefreshRefused(refreshError) ? error : refreshError);
          }
        }

        return Promise.reject(error);
      },
    );
  }

  protected appApi(): AxiosInstance {
    const api = axios.create({
      baseURL: "https://api.twitch.tv/helix",
      timeout: REQUEST_TIMEOUT_MS,
    });
    this.appInterceptor(api);
    return api;
  }

  protected appInterceptor(api: AxiosInstance): void {
    api.interceptors.request.use(
      async (config: InternalAxiosRequestConfig) => {
        let token: string;

        try {
          const { access_token, expires_in, updated_at } = await getTwitchAppToken();
          if (this.checkTokenExpiry(updated_at, expires_in)) {
            const newToken = await this.refreshAppToken();
            if (!newToken) return Promise.reject(new Error("Failed to refresh app token"));
            token = newToken as string;
          } else {
            token = access_token;
          }
        } catch {
          // No token in DB yet — bootstrap by fetching a fresh one from Twitch
          console.log("⚡ No app token in database, bootstrapping...");
          const newToken = await this.refreshAppToken();
          if (!newToken) return Promise.reject(new Error("Failed to bootstrap app token"));
          token = newToken as string;
        }

        config.headers["Client-Id"] = process.env.TWITCH_CLIENT_ID;
        config.headers["Content-Type"] = "application/json";
        config.headers["Authorization"] = `Bearer ${token}`;
        return config;
      },
      (error) => {
        return Promise.reject(error);
      },
    );

    api.interceptors.response.use(
      (response: AxiosResponse) => {
        // Track successful request (sync, never throws)
        try {
          trackTwitchApiRequest(
            response.config.method?.toUpperCase() || "UNKNOWN",
            normalizeEndpoint(response.config.url || ""),
            String(response.status),
            "twitch-app",
            ratelimitRemaining(response.headers as Headers),
          );
        } catch {}
        return response;
      },
      async (error: AxiosError) => {
        const config = error.config as RetryConfig;
        if (!config) return Promise.reject(error);

        const statusCode = error.response?.status;
        const currentRetryCount = config.__retryCount || 0;

        // Track error request (sync, never throws) - only on final failure
        if (!(statusCode === 401 && currentRetryCount < this.MAX_RETRIES)) {
          try {
            trackTwitchApiRequest(
              config.method?.toUpperCase() || "UNKNOWN",
              normalizeEndpoint(config.url || ""),
              statusCode ? String(statusCode) : "ERROR",
              "twitch-app",
              ratelimitRemaining(error.response?.headers as Headers | undefined),
            );
          } catch {}
        }

        const rateLimitRetry = this.handleRateLimit(api, error, config, "twitch-app");
        if (rateLimitRetry) return rateLimitRetry;

        if (statusCode === 401 && currentRetryCount < this.MAX_RETRIES) {
          // Twitch also answers 401 when the streamer hasn't given a permission.
          // A new token doesn't help then, and every service shares this one.
          if (await this.isTokenValid(config.headers?.["Authorization"])) return Promise.reject(error);
          config.__retryCount = currentRetryCount + 1;
          try {
            console.debug("🔄 Token invalid, attempting to refresh for app token");
            const newToken = await this.refreshAppToken();
            if (!newToken) {
              return Promise.reject(new Error("Failed to refresh app token"));
            }
            config.headers = config.headers || {};
            config.headers["Authorization"] = `Bearer ${newToken}`;
            console.debug("✅ Token refreshed, retrying request");
            return api(config);
          } catch (refreshError) {
            console.error(`[twitch-api] app token refresh failed: ${describeError(refreshError)}`);
            return Promise.reject(refreshError);
          }
        }

        return Promise.reject(error);
      },
    );
  }

  /**
   * A Helix 429 gets one retry after a short wait when it is the general
   * bucket (see rate-limit.ts). Returns that retry, or null to let the caller
   * reject; in that case the error's message now says it was the rate limit.
   */
  private handleRateLimit(
    api: AxiosInstance,
    error: AxiosError,
    config: RetryConfig,
    bucket: string,
  ): Promise<AxiosResponse> | null {
    if (error.response?.status !== 429) return null;
    const headers = error.response.headers as Headers;

    error.message = rateLimitMessage(config.method?.toUpperCase() || "UNKNOWN", normalizeEndpoint(config.url || ""), headers);
    warnRateLimited(bucket, error.message);

    const delay = config.__rateLimitRetried ? null : rateLimitRetryDelay(429, headers);
    if (delay === null) return null;
    config.__rateLimitRetried = true;
    return new Promise((resolve) => setTimeout(resolve, delay)).then(() => api(config));
  }

  private checkTokenExpiry(updated_at: string, expires_in: number): boolean {
    const updatedAtTimestamp = new Date(updated_at).getTime();
    const expiresInMs = expires_in * 1000; // Convert seconds to milliseconds
    const isExpired = Date.now() > updatedAtTimestamp + expiresInMs;
    return isExpired;
  }

  private refreshUserToken(broadcaster_id: string): Promise<string | null> {
    const inFlight = TwitchApiBaseClient.refreshInFlight.get(broadcaster_id);
    if (inFlight) return inFlight;
    const refresh = this.doRefreshUserToken(broadcaster_id).finally(() => {
      TwitchApiBaseClient.refreshInFlight.delete(broadcaster_id);
    });
    TwitchApiBaseClient.refreshInFlight.set(broadcaster_id, refresh);
    return refresh;
  }

  /**
   * Other processes refresh the same channel too. Whichever stores its grant
   * first wins; this one then goes on with the stored access token, whether
   * its own grant came too late or Twitch refused a refresh token that had
   * just been used.
   */
  private async doRefreshUserToken(broadcaster_id: string): Promise<string | null> {
    let stored: StoredChannelTokens | null = null;
    try {
      // get the refresh token from the database
      stored = await getStoredChannelTokens(supabase, broadcaster_id);
      const refreshToken = stored.refreshToken;
      // refresh the token
      const response = await axios.post<RefreshTwitchTokenResponse>(
        TWITCH_TOKEN_URL,
        tokenRequestBody({ grant_type: "refresh_token", refresh_token: refreshToken }),
        { timeout: REQUEST_TIMEOUT_MS },
      );
      // update the token in the database
      return await storeRefreshedChannelTokens(supabase, broadcaster_id, stored, response.data);
    } catch (error) {
      const newer = stored && isRefreshRefused(error) ? await newerAccessToken(broadcaster_id, stored) : null;
      if (newer) return newer;
      console.error(`[twitch-api] user token refresh failed: ${describeError(error)}`);
      void logTokenRefreshFailure(broadcaster_id, error);
      if (isLoginRefused(error)) {
        // The dashboard asks the streamer to reconnect. Not awaited: it must not change how the refresh fails.
        markTwitchLoginRefused(supabase, broadcaster_id, stored?.refreshTokenCiphertext ?? null).catch((markError: unknown) =>
          reportBroadcasterError(supabase, markError, "twitch-api.mark-login-refused", broadcaster_id),
        );
      }
      throw error;
    }
  }

  /** Asks Twitch whether a token still works. No answer counts as no, so the caller refreshes as before. */
  private async isTokenValid(authorization: unknown): Promise<boolean> {
    if (typeof authorization !== "string") return false;
    try {
      await axios.get("https://id.twitch.tv/oauth2/validate", { headers: { Authorization: authorization }, timeout: REQUEST_TIMEOUT_MS });
      return true;
    } catch {
      return false;
    }
  }

  private refreshAppToken(): Promise<string | null> {
    if (TwitchApiBaseClient.appRefreshInFlight) return TwitchApiBaseClient.appRefreshInFlight;
    const refresh = this.doRefreshAppToken().finally(() => {
      TwitchApiBaseClient.appRefreshInFlight = null;
    });
    TwitchApiBaseClient.appRefreshInFlight = refresh;
    return refresh;
  }

  private async doRefreshAppToken(): Promise<string | null> {
    try {
      const response = await axios.post(TWITCH_TOKEN_URL, tokenRequestBody({ grant_type: "client_credentials" }), {
        timeout: REQUEST_TIMEOUT_MS,
      });

      await updateTwitchAppToken(response.data.access_token, response.data.expires_in);

      return response.data.access_token;
    } catch (error) {
      console.error(`[twitch-api] app token refresh failed: ${describeError(error)}`);
      throw error;
    }
  }
}

/**
 * The access token another process stored since `used` was read, if any. That
 * process gets its answer from Twitch first and stores it after, so an
 * unchanged row is read once more a moment later. A failed read leaves the
 * refresh's own error as the one that is reported.
 */
async function newerAccessToken(broadcasterId: string, used: StoredChannelTokens): Promise<string | null> {
  try {
    const newer = await getNewerChannelAccessToken(supabase, broadcasterId, used);
    if (newer) return newer;
    await new Promise((resolve) => setTimeout(resolve, STORE_WAIT_MS));
    return await getNewerChannelAccessToken(supabase, broadcasterId, used);
  } catch {
    return null;
  }
}
