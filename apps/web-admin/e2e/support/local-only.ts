const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * The address back, or an error when it isn't on this computer. The tests make
 * admins and publish posts, so they never run against a shared database.
 */
export function requireLocal(name: string, value: string | undefined): string {
  const host = value && URL.canParse(value) ? new URL(value).hostname : null;
  if (value && host && LOCAL_HOSTS.has(host)) return value;
  throw new Error(`${name} has to be on localhost, and it is ${host ?? "missing"}. The CMS browser tests only run against the local Supabase stack.`);
}
