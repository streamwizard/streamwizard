import { createPublicKey } from "node:crypto";
import type { JWTPayload } from "jose";
import { readKmsSigningKey } from "./env";
import type { KmsSigningKey } from "./kms-env";
import type { ServiceName } from "./policy";
import { publicKeyId } from "./public-keys";

// Signs with a key that stays in Infisical KMS. This process only holds a login
// that may use the key, so there is no private key here to steal.

/** For each request. A push has 3 seconds in all (@repo/ws-client). */
const TIMEOUT_MS = 2_000;
/** After a failure, calls fail at once for this long instead of each waiting for the timeout. */
const PAUSE_AFTER_FAILURE_MS = 5_000;
/** Log in again this long before the login ends. */
const LOGIN_MARGIN_MS = 60_000;

/** Infisical doesn't answer, or refuses. Holds the status, never the body: that can hold more than we want in a log. */
export class KmsError extends Error {
  override name = "KmsError";
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

export interface KmsSigner {
  /** The service this key belongs to. */
  service: ServiceName;
  /** The public half of the key, base64url. Infisical is asked once. */
  publicKey(): Promise<string>;
  /** The `kid` for the token header. */
  kid(): Promise<string>;
  /** The Ed25519 signature of `data`. */
  sign(data: string): Promise<Buffer>;
  /** A signed JWT. jose needs the key itself for that, and KMS doesn't give it. */
  signJwt(payload: () => JWTPayload): Promise<string>;
}

/** Requests to Infisical KMS as the machine identity of this app. Logs in when needed. */
function createKmsClient({ url, clientId, clientSecret }: KmsSigningKey) {
  const base = url.replace(/\/+$/, "");
  let login: Promise<{ token: string; until: number }> | null = null;

  async function send(
    what: string,
    method: "GET" | "POST",
    path: string,
    body?: unknown,
    token?: string,
  ): Promise<Record<string, unknown>> {
    let res: Response;
    try {
      res = await fetch(`${base}${path}`, {
        method,
        headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: "error",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      throw new KmsError(
        `Infisical KMS didn't answer the ${what}: ${error instanceof Error ? error.name : "unknown error"}`,
      );
    }
    if (!res.ok) throw new KmsError(`Infisical KMS refused the ${what} (${res.status})`, res.status);
    const answer: unknown = await res.json().catch(() => null);
    if (typeof answer !== "object" || answer === null)
      throw new KmsError(`Infisical KMS gave no usable answer to the ${what}`);
    return answer as Record<string, unknown>;
  }

  async function logIn(): Promise<{ token: string; until: number }> {
    const { accessToken, expiresIn } = await send("login", "POST", "/api/v1/auth/universal-auth/login", {
      clientId,
      clientSecret,
    });
    if (typeof accessToken !== "string" || typeof expiresIn !== "number") {
      throw new KmsError("Infisical KMS gave no usable answer to the login");
    }
    return { token: accessToken, until: Date.now() + expiresIn * 1000 - LOGIN_MARGIN_MS };
  }

  /** One login at a time, kept until shortly before it ends. */
  async function accessToken(): Promise<string> {
    const current = login && (await login);
    if (current && current.until > Date.now()) return current.token;
    const next = logIn();
    login = next;
    try {
      return (await next).token;
    } catch (error) {
      if (login === next) login = null;
      throw error;
    }
  }

  let failure: { error: unknown; until: number } | null = null;

  return async function request(
    what: string,
    method: "GET" | "POST",
    path: string,
    body?: unknown,
  ): Promise<Record<string, unknown>> {
    if (failure && failure.until > Date.now()) throw failure.error;
    try {
      const answer = await send(what, method, path, body, await accessToken()).catch(async (error: unknown) => {
        // The login can end early, for example when someone revokes it: try a new one once.
        if (!(error instanceof KmsError) || error.status !== 401 || !login) throw error;
        login = null;
        return send(what, method, path, body, await accessToken());
      });
      failure = null;
      return answer;
    } catch (error) {
      failure = { error, until: Date.now() + PAUSE_AFTER_FAILURE_MS };
      throw error;
    }
  };
}

export function createKmsSigner(key: KmsSigningKey): KmsSigner {
  const request = createKmsClient(key);
  let known: string | null = null;

  async function publicKey(): Promise<string> {
    if (known) return known;
    const answer = await request("public key", "GET", `/api/v1/kms/keys/${key.keyId}/public-key`);
    if (typeof answer.publicKey !== "string") throw new KmsError("Infisical KMS gave no public key");
    const der = Buffer.from(answer.publicKey, "base64");
    const jwk = createPublicKey({ key: der, format: "der", type: "spki" }).export({ format: "jwk" });
    if (jwk.crv !== "Ed25519" || !jwk.x) throw new KmsError("the key in Infisical KMS isn't an ED25519 key");
    known = jwk.x;
    return known;
  }

  const signer: KmsSigner = {
    service: key.service,
    publicKey,
    kid: async () => publicKeyId(await publicKey()),

    async signJwt(payload) {
      const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
      const header = { alg: "EdDSA", kid: await signer.kid(), typ: "JWT" };
      // The payload holds the time, so it is made after the wait for the key id.
      const unsigned = `${part(header)}.${part(payload())}`;
      return `${unsigned}.${(await signer.sign(unsigned)).toString("base64url")}`;
    },

    async sign(data) {
      const { signature } = await request("signing", "POST", `/api/v1/kms/keys/${key.keyId}/sign`, {
        signingAlgorithm: "ED25519",
        data: Buffer.from(data).toString("base64"),
      });
      const bytes = Buffer.from(typeof signature === "string" ? signature : "", "base64");
      if (bytes.length !== 64) throw new KmsError("Infisical KMS gave no Ed25519 signature");
      return bytes;
    },
  };
  return signer;
}

let shared: KmsSigner | null = null;

/** The signer of this process, or null without KMS_KEY_ID. Service tokens and node tokens use the same key and login. */
export function kmsSigner(): KmsSigner | null {
  if (shared) return shared;
  const key = readKmsSigningKey();
  shared = key && createKmsSigner(key);
  return shared;
}

/** Test-only: forget the key and the login. */
export function resetKmsSigner(): void {
  shared = null;
}
