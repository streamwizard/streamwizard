import { expect, test } from "bun:test";
import { keepConnected } from "./redis";

/** A client that gives up `failures` times before Redis answers again. */
function fakeClient(failures: number) {
  const client = {
    tries: 0,
    connected: true,
    onclose: null as (() => void) | null,
    async connect() {
      client.tries++;
      if (client.tries <= failures) {
        client.onclose?.();
        throw new Error("Connection closed");
      }
      client.connected = true;
    },
    close() {
      client.connected = false;
      client.onclose?.();
    },
  };
  return client;
}

const settle = () => Bun.sleep(30);

test("a client that gave up is started again until Redis is back", async () => {
  const client = fakeClient(3);
  keepConnected(client as never, 1);
  client.connected = false;
  client.onclose?.();
  await settle();
  expect(client.connected).toBe(true);
  expect(client.tries).toBe(4);
});

test("closing it ourselves doesn't open it again", async () => {
  const client = fakeClient(0);
  keepConnected(client as never, 1);
  client.close();
  await settle();
  expect(client.tries).toBe(0);
});
