import { expect, test } from "bun:test";
import { createCommandClient } from "./redis";

/** Opens clients like Bun 1.3's: one that gave up connects again, but its commands keep failing. */
function fakeRedis() {
  const redis = { up: true, opened: 0, drop: () => {} };
  const open = () => {
    redis.opened++;
    let gaveUp = false;
    const client = {
      onclose: null as (() => void) | null,
      async connect() {
        if (redis.up) return;
        giveUp();
        throw new Error("Connection closed");
      },
      async get() {
        if (gaveUp) throw new Error("Connection has failed");
        return "value";
      },
      close: () => client.onclose?.(),
    };
    const giveUp = () => {
      gaveUp = true;
      client.onclose?.();
    };
    redis.drop = giveUp;
    return client as never;
  };
  return { redis, open };
}

const settle = () => Bun.sleep(30);

test("commands work again after a long outage", async () => {
  const { redis, open } = fakeRedis();
  const client = createCommandClient("redis://test", open, 1);
  await client.connect();
  redis.up = false;
  redis.drop();
  await settle();
  await expect(client.get("key")).rejects.toThrow("Connection has failed");
  expect(redis.opened).toBeGreaterThan(2);
  redis.up = true;
  await settle();
  expect(await client.get("key")).toBe("value");
});

test("a client that says twice it gave up is replaced once", async () => {
  const { redis, open } = fakeRedis();
  createCommandClient("redis://test", open, 1);
  const { drop } = redis;
  drop();
  drop();
  await settle();
  expect(redis.opened).toBe(2);
});

test("closing it ourselves doesn't open it again", async () => {
  const { redis, open } = fakeRedis();
  createCommandClient("redis://test", open, 1).close();
  await settle();
  expect(redis.opened).toBe(1);
});
