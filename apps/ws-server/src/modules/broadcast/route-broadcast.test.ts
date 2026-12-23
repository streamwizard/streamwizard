import { afterEach, describe, expect, mock, test } from "bun:test";

process.env.NODE_ENV = "development";
process.env.SUPABASE_URL ??= "http://127.0.0.1:54321";
process.env.SUPABASE_SECRET_KEY ??= "test-secret";
process.env.TOKEN_ENCRYPTION_KEY ??= "test-key";
mock.module("@repo/supabase", () => ({ supabase: {} }));

const { routeBotBroadcast } = await import("./route-broadcast");
const { rooms } = await import("@/modules/rooms/rooms");

const USER = "u-route-broadcast";

/** A subscriber that listens to these types (none: to everything). `sent` is what Bun's send() answers. */
function subscriber(channels: string[], sent = 1) {
  const got: string[] = [];
  const send = (frame: string) => {
    got.push(frame);
    return sent;
  };
  return { got, socket: { data: { channels: new Set(channels) }, send } };
}

function open(...subscribers: ReturnType<typeof subscriber>[]): void {
  rooms.set(USER, { subscribers: new Set(subscribers.map((s) => s.socket)) } as never);
}

const play = () => routeBotBroadcast({ userId: USER, type: "workflow.overlay", payload: {} }, "test");

afterEach(() => void rooms.delete(USER));

describe("delivered", () => {
  test("false when only the workflow builder is open: it listens to something else", () => {
    const builder = subscriber(["workflow.run"]);
    open(builder);
    expect(play()).toEqual({ delivered: false });
    expect(builder.got).toEqual([]);
  });

  test("true when an overlay is open too, whether it listens to everything or to this type", () => {
    for (const overlay of [subscriber([]), subscriber(["workflow.overlay"])]) {
      open(subscriber(["workflow.run"]), overlay);
      expect(play()).toEqual({ delivered: true });
      expect(overlay.got).toHaveLength(1);
    }
  });

  test("false when nothing is open, or the frame was dropped", () => {
    expect(play()).toEqual({ delivered: false });
    open(subscriber([], 0));
    expect(play()).toEqual({ delivered: false });
  });
});
