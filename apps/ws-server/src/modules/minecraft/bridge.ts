import { actionTriggerSchema, type ActionTrigger } from "@repo/schemas/minecraft/actions";
import { audioChunkSchema, audioEndSchema, parseModMessage, wizardActSchema, wizardPerformSchema, type MinecraftActionResult, wizardHeardSchema, wizardInterruptSchema, wizardLookupSchema, wizardSkillSchema, wizardWorkDoneSchema, wizardWorkAskSchema, wizardWorkSaySchema, wizardDebugSchema, wizardSpeakSchema, coenSpeakSchema, coenPerformSchema, coenHeardSchema, villagerSaySchema, riftChatSchema, riftChatRemoveSchema } from "@repo/schemas/minecraft/bridge";
import { z } from "zod";
import { redeemHandlingFor, type TriggerOutcome } from "./outcome";
import {
  activeMinion,
  applyDisconnect,
  applyEvent,
  applyHello,
  applyTrapArmed,
  createServerState,
  type MinecraftServerState,
  type MinionState,
} from "./state";

// The bridge to Minecraft servers running the StreamWizard mod: one socket
// per server, the server's state, and action.trigger → action.result
// matching. Knows nothing about Bun: a socket is anything that can send text
// and close, so tests drive it without a network.

/** What the bridge needs from a socket. Bun's ServerWebSocket fits. */
export interface MinecraftSocket {
  send(data: string): unknown;
  close(code?: number, reason?: string): void;
}

/** Backend→mod messages other than action.trigger and ping. */
const otherMessageSchema = z.discriminatedUnion("type", [wizardPerformSchema, wizardSpeakSchema, wizardInterruptSchema, wizardActSchema, wizardLookupSchema, wizardSkillSchema, wizardWorkDoneSchema, wizardWorkAskSchema, wizardWorkSaySchema, wizardDebugSchema, wizardHeardSchema, audioChunkSchema, audioEndSchema, coenSpeakSchema, coenPerformSchema, coenHeardSchema, villagerSaySchema, riftChatSchema, riftChatRemoveSchema]);
export type OtherMessage = z.input<typeof otherMessageSchema>;

/** A trigger as a caller asks for it; the bridge adds type and request_id. */
export type TriggerRequest = Omit<ActionTrigger, "type" | "request_id" | "v">;

export interface MinecraftBridgeDeps {
  /** How long to wait for action.result before giving up (the action may still run). */
  resultTimeoutMs: number;
  newRequestId: () => string;
  now: () => number;
  log: (message: string) => void;
}

type Settled = Extract<TriggerOutcome, { sent: true }>;

/** What a tap sees: a server's socket opening and closing, and every frame either way. */
export type BridgeTapEvent =
  | { kind: "connect" | "disconnect"; serverId: string }
  /** A frame from the mod as it arrived, before parsing (so bad frames show too). */
  | { kind: "in"; serverId: string; raw: string }
  /** A trigger that was sent to the mod. */
  | { kind: "out"; serverId: string; message: ActionTrigger };

export type BridgeTap = (event: BridgeTapEvent) => void;

interface Pending {
  action: ActionTrigger["action"];
  playerUuid: string;
  settle: (outcome: Settled) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface Connection {
  socket: MinecraftSocket;
  pending: Map<string, Pending>;
}

/** Distinct unknown message types we log, so a chatty new mod can't flood the logs. */
const MAX_LOGGED_UNKNOWN_TYPES = 50;
/** Timed-out request ids we remember, to tell a late result from a stray one. */
const MAX_TIMED_OUT = 500;

export function createMinecraftBridge(deps: MinecraftBridgeDeps) {
  const connections = new Map<string, Connection>();
  // Per server, not per connection: rift and minion state outlive a reconnect.
  const states = new Map<string, MinecraftServerState>();
  const loggedUnknownTypes = new Set<string>();
  const timedOut = new Set<string>();
  const taps = new Set<BridgeTap>();

  /** A tap is a watcher (the dev console): one that throws must not break the bridge. */
  function emit(event: BridgeTapEvent): void {
    for (const tap of taps) {
      try {
        tap(event);
      } catch (err) {
        deps.log(`[minecraft] tap failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  function stateOf(serverId: string): MinecraftServerState {
    let state = states.get(serverId);
    if (!state) {
      state = createServerState();
      states.set(serverId, state);
    }
    return state;
  }

  function settle(connection: Connection, requestId: string, outcome: Settled): boolean {
    const pending = connection.pending.get(requestId);
    if (!pending) return false;
    clearTimeout(pending.timer);
    connection.pending.delete(requestId);
    pending.settle(outcome);
    return true;
  }

  function rememberTimedOut(requestId: string): void {
    timedOut.add(requestId);
    if (timedOut.size > MAX_TIMED_OUT) {
      const oldest = timedOut.values().next().value;
      if (oldest !== undefined) timedOut.delete(oldest);
    }
  }

  function onResult(serverId: string, connection: Connection, result: MinecraftActionResult): void {
    const requestId = result.request_id;
    const pending = requestId ? connection.pending.get(requestId) : undefined;
    if (!requestId || !pending) {
      const late = requestId !== undefined && timedOut.delete(requestId);
      deps.log(`[minecraft] ${late ? "late" : "unmatched"} action.result server=${serverId} action=${result.action ?? "-"} status=${result.status}`);
      return;
    }
    if (result.status === "ok" && pending.action === "trap.mimic") {
      applyTrapArmed(stateOf(serverId), requestId, "mimic", pending.playerUuid);
    }
    settle(connection, requestId, {
      sent: true,
      requestId,
      status: result.status,
      message: result.message,
      redeem: redeemHandlingFor(pending.action, result.status),
    });
  }

  /** A server's socket closed. Pending triggers end as "disconnected": they may have run. */
  function disconnect(serverId: string, socket: MinecraftSocket): void {
    const connection = connections.get(serverId);
    if (!connection || connection.socket !== socket) return;
    connections.delete(serverId);
    for (const requestId of [...connection.pending.keys()]) {
      settle(connection, requestId, { sent: true, requestId, status: "disconnected", redeem: "hold" });
    }
    applyDisconnect(stateOf(serverId));
    deps.log(`[minecraft] disconnected server=${serverId}`);
    emit({ kind: "disconnect", serverId });
  }

  return {
    /** A server's socket opened. A newer socket for the same server replaces the old one. */
    connect(serverId: string, socket: MinecraftSocket): void {
      const previous = connections.get(serverId);
      if (previous && previous.socket !== socket) {
        disconnect(serverId, previous.socket);
        previous.socket.close(4000, "Replaced by a newer connection");
      }
      connections.set(serverId, { socket, pending: new Map() });
      stateOf(serverId).ready = false;
      deps.log(`[minecraft] connected server=${serverId}`);
      emit({ kind: "connect", serverId });
    },

    disconnect,

    /** One text frame from a server's socket. Never throws on bad input. */
    handleMessage(serverId: string, socket: MinecraftSocket, raw: string): void {
      const connection = connections.get(serverId);
      if (!connection || connection.socket !== socket) return;
      emit({ kind: "in", serverId, raw });

      const parsed = parseModMessage(raw);
      if (!parsed.ok) {
        if (parsed.reason === "unknown_type") {
          if (!loggedUnknownTypes.has(parsed.type) && loggedUnknownTypes.size < MAX_LOGGED_UNKNOWN_TYPES) {
            loggedUnknownTypes.add(parsed.type);
            deps.log(`[minecraft] skipped unknown message type "${parsed.type}" server=${serverId}`);
          }
        } else {
          deps.log(`[minecraft] dropped a ${parsed.reason === "malformed" ? `malformed ${parsed.type}` : "non-JSON"} frame server=${serverId}`);
        }
        return;
      }

      const msg = parsed.msg;
      const state = stateOf(serverId);
      switch (msg.type) {
        case "hello":
          applyHello(state, msg);
          deps.log(`[minecraft] hello server=${serverId} mod=${msg.plugin_version} mc=${msg.server_version} actions=${msg.actions.length} players=${msg.online_players.length}`);
          return;
        case "action.result":
          onResult(serverId, connection, msg);
          return;
        case "error":
          // The mod couldn't handle one of our messages, so no action.result follows.
          deps.log(`[minecraft] mod error ${msg.code} server=${serverId}`);
          if (msg.request_id) {
            settle(connection, msg.request_id, { sent: true, requestId: msg.request_id, status: "mod_error", code: msg.code, redeem: "refund" });
          }
          return;
        default:
          applyEvent(state, msg, deps.now());
      }
    },

    /**
     * Sends one action.trigger and resolves with its outcome. Never rejects and
     * never retries. Refuses (unsent) a trigger that fails the strict schema, an
     * action the server didn't list in hello, an offline player, or a player
     * in their rift (except control.input, which only steers a minion).
     */
    /**
     * Sends one of the other backend→mod messages (the Wizard's answer and speech), checked against its strict
     * schema. False when it is malformed, the server isn't connected, or the frame was dropped.
     */
    send(serverId: string, message: OtherMessage): boolean {
      const parsed = otherMessageSchema.safeParse(message);
      if (!parsed.success) {
        deps.log(`[minecraft] refused to send a malformed ${(message as { type?: string }).type ?? "message"} server=${serverId}`);
        return false;
      }
      const connection = connections.get(serverId);
      if (!connection) return false;
      return connection.socket.send(JSON.stringify(parsed.data)) !== 0;
    },

    trigger(serverId: string, request: TriggerRequest): Promise<TriggerOutcome> {
      const requestId = deps.newRequestId();
      const parsed = actionTriggerSchema.safeParse({ ...request, type: "action.trigger", request_id: requestId });
      if (!parsed.success) return Promise.resolve({ sent: false, refused: "invalid_trigger", redeem: "refund" });
      const message = parsed.data;

      const connection = connections.get(serverId);
      if (!connection) return Promise.resolve({ sent: false, refused: "not_connected", redeem: "refund" });
      const state = stateOf(serverId);
      if (!state.ready) return Promise.resolve({ sent: false, refused: "not_ready", redeem: "refund" });
      if (!state.actions.has(message.action)) return Promise.resolve({ sent: false, refused: "unsupported_action", redeem: "refund" });
      const player = message.player_uuid.toLowerCase();
      if (!state.online.has(player)) return Promise.resolve({ sent: false, refused: "player_offline", redeem: "refund" });
      if (message.action !== "control.input" && state.inRift.has(player)) {
        return Promise.resolve({ sent: false, refused: "in_rift", redeem: "refund" });
      }

      // Bun answers 0 when the frame was dropped (socket closing): it never reached the mod.
      if (connection.socket.send(JSON.stringify(message)) === 0) {
        return Promise.resolve({ sent: false, refused: "not_connected", redeem: "refund" });
      }
      emit({ kind: "out", serverId, message });
      // The result can only arrive in a later message event, so registering after the send is safe.
      return new Promise<TriggerOutcome>((resolve) => {
        const timer = setTimeout(() => {
          rememberTimedOut(requestId);
          settle(connection, requestId, { sent: true, requestId, status: "timeout", redeem: "hold" });
        }, deps.resultTimeoutMs);
        connection.pending.set(requestId, { action: message.action, playerUuid: player, settle: resolve, timer });
      });
    },

    /** The viewer's minion if we believe one runs, for forwarding their chat as control.input. */
    activeMinion(serverId: string, viewerId: string): MinionState | null {
      const state = states.get(serverId);
      return state ? activeMinion(state, viewerId, deps.now()) : null;
    },

    /** Read-only view of a server's state, for status pages and tests. */
    state(serverId: string): Readonly<MinecraftServerState> | undefined {
      return states.get(serverId);
    },

    /** Whether a server's socket is open right now (it may not have sent hello yet). */
    connected(serverId: string): boolean {
      return connections.has(serverId);
    },

    /** Watch every server's sockets and frames. Returns the unsubscribe. */
    tap(listener: BridgeTap): () => void {
      taps.add(listener);
      return () => {
        taps.delete(listener);
      };
    },
  };
}

export type MinecraftBridge = ReturnType<typeof createMinecraftBridge>;

/** The live bridge. Results normally arrive within a server tick; 10 s covers a lagging server. */
export const minecraftBridge = createMinecraftBridge({
  resultTimeoutMs: 10_000,
  newRequestId: () => crypto.randomUUID(),
  now: Date.now,
  log: (message) => console.log(message),
});
