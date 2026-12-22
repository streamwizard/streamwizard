import { createHash, randomBytes } from "crypto";

// Shared by the OBS-node and ingest-node create actions: a one-time claim
// token (only its hash is stored) and the install command that hands it to
// the box.

export interface ClaimToken {
  rawToken: string;
  tokenHash: string;
  /** ISO time the claim stops working. */
  expiresAt: string;
}

export function generateClaimToken(ttlMs: number): ClaimToken {
  const rawToken = randomBytes(32).toString("base64url");
  const tokenHash = createHash("sha256").update(rawToken).digest("hex");
  return { rawToken, tokenHash, expiresAt: new Date(Date.now() + ttlMs).toISOString() };
}

const RAW_GITHUB = "https://raw.githubusercontent.com/streamwizard";

function installCommand(scriptUrl: string, args: string[]): string {
  return `curl -fsSL ${scriptUrl} \\\n  | sudo bash -s -- ${args.join(" ")}`;
}

/** Install command for an ingest node, from the ingest-server repo. */
export function ingestNodeInstallCommand(restApiUrl: string, rawToken: string): string {
  return installCommand(`${RAW_GITHUB}/ingest-server/main/scripts/install.sh`, [
    `--rest-api-url=${restApiUrl}`,
    `--token=${rawToken}`,
    "--start",
  ]);
}

/**
 * Install command for an OBS node, from apps/obs-instance-manager on the
 * branch this environment runs. The installer fetches its other files, and
 * picks the image, by the same ref.
 */
export function obsNodeInstallCommand(ref: "production" | "staging", restApiUrl: string, rawToken: string): string {
  return installCommand(`${RAW_GITHUB}/streamwizard/${ref}/apps/obs-instance-manager/scripts/install.sh`, [
    `--ref=${ref}`,
    `--rest-api-url=${restApiUrl}`,
    `--token=${rawToken}`,
    "--start",
  ]);
}
