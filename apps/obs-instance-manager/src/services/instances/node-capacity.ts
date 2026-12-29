import type { Node } from "@/types";

/** This node can't take another running instance. Carries the HTTP status for the route. */
export class NodeCapacityError extends Error {
  constructor(
    message: string,
    readonly status: 409 | 503,
  ) {
    super(message);
  }
}

/** Throws when `activeCount` instances already fill the node. */
export function requireRoom(node: Node, activeCount: number): void {
  // Consumer NVIDIA drivers cap concurrent NVENC sessions (8 as of the 500+
  // driver series) independent of VRAM headroom -- Quadro/RTX-A cards have no
  // such cap, which is why this is a per-node config value (null = unlimited)
  // rather than a hardcoded constant. One instance == one NVENC session in
  // this architecture, so activeCount is exact.
  const encoders = node.max_encoder_sessions ?? Infinity;
  if (activeCount >= Math.min(node.max_instances, encoders)) {
    throw new NodeCapacityError("This Cloud OBS server is full right now. Try again later.", 409);
  }
}
