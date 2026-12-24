/**
 * The host of an address we send to the StreamWizard Live app or the OBS plugin,
 * without the spaces around it. Null when it isn't 1 to 253 visible ASCII
 * characters: the plugin refuses an answer with such a host
 * (crates/plugin-auth/src/answer.rs).
 */
export function readIngestHost(value: string): string | null {
  const host = value.trim();
  return /^[\x21-\x7e]{1,253}$/.test(host) ? host : null;
}
