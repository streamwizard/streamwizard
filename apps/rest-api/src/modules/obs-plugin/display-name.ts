/** The longest name the plugin takes (crates/plugin-auth, src/answer.rs). */
const MAX_NAME_LENGTH = 256;

/**
 * A name as the plugin can show it: a control character becomes a space, and
 * what is too long is cut. The plugin refuses the whole answer otherwise.
 */
export function pluginDisplayName(name: string): string {
  return [...name.replace(/\p{Cc}/gu, " ")].slice(0, MAX_NAME_LENGTH).join("");
}
