import { createHash, randomBytes } from "crypto";
import type { KeyedNode } from "@repo/supabase/queries/obs-nodes/node-keys";

// A replacement key for a node, and the command an admin runs there to put it
// in the node's .env. Only its hash is stored; the key itself is shown once,
// inside the command.

export function generateNodeKey(): { key: string; keyHash: string } {
  const key = randomBytes(32).toString("hex");
  return { key, keyHash: createHash("sha256").update(key).digest("hex") };
}

/** Swaps the NODE_API_KEY line of ./.env for the key on stdin. The file keeps its owner and mode, and changes in one step. */
const SWAP_KEY = [
  "IFS= read -r key",
  "cp -p .env .env.new",
  `{ grep -v "^NODE_API_KEY=" .env; printf "NODE_API_KEY=%s\\n" "$key"; } > .env.new`,
  "mv .env.new .env",
].join(" && ");

const NODES: Record<KeyedNode, { shell: string; folder: string; missing: string; restart: string }> = {
  obs: {
    // The user and folder install.sh sets up.
    shell: "sudo -u obs bash -c",
    folder: "cd /opt/obs-instance-manager && ",
    missing: "No node found in /opt/obs-instance-manager.",
    // Only the manager: gpu-xserver holds the screen of every running instance.
    restart: "docker compose up -d --no-deps --force-recreate api",
  },
  ingest: {
    shell: "sudo bash -c",
    folder: "",
    missing: "Run this in the folder with docker-compose.yml and .env.",
    restart: "docker compose up -d",
  },
};

/**
 * The key goes in through stdin, from the shell's own printf, so it is not in
 * the process list or in sudo's log. The space in front keeps the line out of
 * the shell's history.
 */
export function replaceKeyCommand(kind: KeyedNode, key: string): string {
  const { shell, folder, missing, restart } = NODES[kind];
  const check = `${folder}[ -f docker-compose.yml ] && grep -q "^NODE_API_KEY=" .env`;
  return ` printf '%s\\n' '${key}' \\\n  | ${shell} '{ ${check}; } || { echo "${missing}" >&2; exit 1; }; ${SWAP_KEY} && ${restart}'`;
}
