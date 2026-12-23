// Media library files live at assets/<user>/<environment>/<asset>/<file>. The
// environment is there because staging and production may use one bucket, and
// neither database knows the other's files. Files from before it was added are
// at assets/<user>/<asset>/<file>.

const ENVIRONMENTS = ["development", "staging", "production"] as const;
export type AssetEnvironment = (typeof ENVIRONMENTS)[number];

export function assetKey(file: { userId: string; environment: AssetEnvironment; assetId: string; fileName: string }): string {
  return `assets/${file.userId}/${file.environment}/${file.assetId}/${file.fileName}`;
}

/** Which environment a file was uploaded in, or null when its path doesn't say. */
export function assetKeyEnvironment(key: string): AssetEnvironment | null {
  const name = key.split("/")[2];
  return ENVIRONMENTS.find((environment) => environment === name) ?? null;
}

/** Whether the key is this user's file, with or without an environment in it. */
export function isAssetKeyOf(key: string, userId: string, assetId: string): boolean {
  const environment = assetKeyEnvironment(key);
  return key.startsWith(environment ? assetKey({ userId, environment, assetId, fileName: "" }) : `assets/${userId}/${assetId}/`);
}
