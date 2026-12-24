import { afterAll, afterEach, expect, mock, test } from "bun:test";
import { act } from "react";
import { installDom } from "@/lib/test-dom";

const dom = await installDom();

let say: (state: string) => void = () => {};
const channel = { subscribe: (listener: (state: string) => void) => void (say = listener) };
const realClient = { ...(await import("@repo/supabase/next/client")) };
mock.module("@repo/supabase/next/client", () => ({
  ...realClient,
  createBrowserClient: () => ({
    channel: () => channel,
    removeChannel: async () => {},
    auth: { getSession: async () => ({ data: { session: null } }) },
    realtime: { setAuth: async () => {} },
  }),
}));
const { useRealtimeChannel } = await import("./use-realtime-channel");

/** A page that loaded its messages before the live feed was up, and reads them again when told to. */
function Ticket({ load }: { load: () => void }) {
  return <p>{useRealtimeChannel("ticket:1", (one) => one, load)}</p>;
}

const connection = (state: string) => act(async () => say(state));

afterEach(dom.unmount);
afterAll(async () => {
  mock.module("@repo/supabase/next/client", () => realClient);
  await dom.restore();
});

test("catches up once the live feed is up, and again after every drop", async () => {
  const load = mock(() => {});
  await dom.render(<Ticket load={load} />);
  expect(dom.text()).toBe("connecting");
  expect(load).not.toHaveBeenCalled();

  await connection("SUBSCRIBED");
  expect(dom.text()).toBe("subscribed");
  expect(load).toHaveBeenCalledTimes(1);

  await connection("CHANNEL_ERROR");
  expect(dom.text()).toBe("reconnecting");
  expect(load).toHaveBeenCalledTimes(1);

  await connection("SUBSCRIBED");
  expect(load).toHaveBeenCalledTimes(2);
});
