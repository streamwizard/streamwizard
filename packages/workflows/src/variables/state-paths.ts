/**
 * Channel and viewer values in text and checks: `{{ state.deaths }}` reads a
 * channel value, `{{ viewer.points }}` the value of the viewer the event is
 * about. Keys are the streamer's own and change outside the workflow, so any
 * well-formed key is accepted on save and a missing one reads as empty.
 *
 * The engine loads only the keys a step uses (stateKeysUsed), right before
 * the step runs.
 */

const STATE_PATH = /^(state|viewer)\.([a-z0-9_]{1,64})$/;

export type StateKeys = { channel: string[]; viewer: string[] };

/** `state.deaths` → channel key "deaths"; null for any other path. */
export function stateKeyOf(path: string): { root: "state" | "viewer"; key: string } | null {
  const match = STATE_PATH.exec(path);
  return match ? { root: match[1] as "state" | "viewer", key: match[2] as string } : null;
}

export function isStatePath(path: string): boolean {
  return STATE_PATH.test(path);
}

/** The channel and viewer keys among a step's variable paths, each once. */
export function stateKeysUsed(paths: readonly string[]): StateKeys {
  const channel = new Set<string>();
  const viewer = new Set<string>();
  for (const path of paths) {
    const found = stateKeyOf(path);
    if (found) (found.root === "state" ? channel : viewer).add(found.key);
  }
  return { channel: [...channel], viewer: [...viewer] };
}
