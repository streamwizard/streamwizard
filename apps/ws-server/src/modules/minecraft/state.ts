import type { MinecraftHello, ModToBackend } from "@repo/schemas/minecraft/bridge";
import type { MinionMode } from "@repo/schemas/minecraft/actions";

// What ws-server knows about one Minecraft server, kept current from the
// mod's messages. The mod drops whatever it sends while disconnected, so:
//
// - online players and the action list are rebuilt from every `hello`;
// - who is in a rift is kept across reconnects (hello doesn't say), and is
//   only as fresh as the last rift.enter / rift.exit we received;
// - after a drop, every minion and armed trap is "unknown" until an event
//   about it arrives again.

/** Traps we keep at most; the oldest go first when one's outcome never arrives. */
const MAX_TRAPS = 1000;

/** Seconds past a minion's expected end before we stop believing it runs. */
const MINION_GRACE_SECONDS = 30;

export interface MinionState {
  minionId: string;
  mode: MinionMode;
  /** The streamer it follows. */
  streamerUuid: string;
  /** Epoch ms the minion should end at, from the last started/extended. */
  endsAt: number;
  status: "running" | "unknown";
}

export interface TrapState {
  trap: string;
  /** Who it was armed on. */
  playerUuid: string;
  /** Known once trap.triggered arrives. */
  trapId?: string;
  status: "armed" | "triggered" | "unknown";
}

export interface MinecraftServerState {
  /** True between this connection's hello and its close. */
  ready: boolean;
  pluginVersion?: string;
  serverVersion?: string;
  actions: Set<string>;
  /** uuid → name. */
  online: Map<string, string>;
  /** Players last seen entering a rift. Survives reconnects. */
  inRift: Set<string>;
  /** By viewer id: the mod allows one minion per viewer. */
  minions: Map<string, MinionState>;
  /** By request id, or trap id for traps armed without one (in-game commands). */
  traps: Map<string, TrapState>;
}

export function createServerState(): MinecraftServerState {
  return { ready: false, actions: new Set(), online: new Map(), inRift: new Set(), minions: new Map(), traps: new Map() };
}

/** A new connection's hello: the action list and online players start over. */
export function applyHello(state: MinecraftServerState, hello: MinecraftHello): void {
  state.ready = true;
  state.pluginVersion = hello.plugin_version;
  state.serverVersion = hello.server_version;
  state.actions = new Set(hello.actions.map((a) => a.action.toLowerCase()));
  state.online = new Map(hello.online_players.map((p) => [p.uuid.toLowerCase(), p.name]));
}

/** The connection dropped: nothing is ready, and running things are unknown. */
export function applyDisconnect(state: MinecraftServerState): void {
  state.ready = false;
  state.online.clear();
  for (const minion of state.minions.values()) minion.status = "unknown";
  for (const trap of state.traps.values()) trap.status = "unknown";
}

/** action.result "ok" for trap.mimic: the trap is armed and waits for a chest. */
export function applyTrapArmed(state: MinecraftServerState, requestId: string, trap: string, playerUuid: string): void {
  state.traps.set(requestId, { trap, playerUuid: playerUuid.toLowerCase(), status: "armed" });
  while (state.traps.size > MAX_TRAPS) {
    const oldest = state.traps.keys().next().value;
    if (oldest === undefined) break;
    state.traps.delete(oldest);
  }
}

/** Keeps the state current from one event. Messages that carry no state are ignored. */
export function applyEvent(state: MinecraftServerState, msg: ModToBackend, now: number): void {
  switch (msg.type) {
    case "player.join":
      state.online.set(msg.player.uuid.toLowerCase(), msg.player.name);
      return;
    case "player.quit":
      // Rift state stays: a player who logs out inside a rift logs back in there.
      state.online.delete(msg.player.uuid.toLowerCase());
      return;
    case "rift.enter":
      state.inRift.add(msg.player.uuid.toLowerCase());
      return;
    case "rift.exit":
      state.inRift.delete(msg.player.uuid.toLowerCase());
      return;
    case "control.started":
    case "control.extended":
      state.minions.set(msg.data.viewer_id, {
        minionId: msg.data.minion_id,
        mode: msg.data.mode,
        streamerUuid: msg.player.uuid.toLowerCase(),
        endsAt: now + msg.data.duration * 1000,
        status: "running",
      });
      return;
    case "control.ended":
      if (state.minions.get(msg.data.viewer_id)?.minionId === msg.data.minion_id) state.minions.delete(msg.data.viewer_id);
      return;
    case "trap.triggered": {
      const key = msg.data.request_id ?? msg.data.trap_id;
      state.traps.set(key, { trap: msg.data.trap, playerUuid: msg.player.uuid.toLowerCase(), trapId: msg.data.trap_id, status: "triggered" });
      return;
    }
    case "trap.mimic_killed":
    case "trap.mimic_escaped":
    case "trap.expired":
      state.traps.delete(msg.data.request_id ?? msg.data.trap_id);
      return;
    default:
      return;
  }
}

/**
 * The viewer's minion, if we believe one runs: chat commands from this viewer
 * should be forwarded as control.input. "unknown" ones count (the mod ignores
 * input for a viewer without a minion), until well past their expected end.
 */
export function activeMinion(state: MinecraftServerState, viewerId: string, now: number): MinionState | null {
  const minion = state.minions.get(viewerId);
  if (!minion) return null;
  if (now > minion.endsAt + MINION_GRACE_SECONDS * 1000) {
    state.minions.delete(viewerId);
    return null;
  }
  return minion;
}
