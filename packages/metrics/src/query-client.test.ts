import { afterAll, expect, mock, test } from "bun:test";

// runFluxQuery's timeout: a query that never answers is cancelled and rejects.
let cancelled = 0;
const real = await import("@influxdata/influxdb-client");
mock.module("@influxdata/influxdb-client", () => ({
  ...real,
  InfluxDB: class {
    getQueryApi() {
      return {
        queryRows(_q: string, observer: { useCancellable?: (c: { cancel(): void; isCancelled(): boolean }) => void }) {
          observer.useCancellable?.({ cancel: () => void cancelled++, isCancelled: () => cancelled > 0 });
        },
      };
    }
  },
}));
const saved = { url: process.env.INFLUXDB_URL, token: process.env.INFLUXDB_TOKEN, org: process.env.INFLUXDB_ORG };
process.env.INFLUXDB_URL = "http://influx.test";
process.env.INFLUXDB_TOKEN = "t";
process.env.INFLUXDB_ORG = "o";
afterAll(() => {
  process.env.INFLUXDB_URL = saved.url;
  process.env.INFLUXDB_TOKEN = saved.token;
  process.env.INFLUXDB_ORG = saved.org;
});

const { runFluxQuery } = await import("./query-client");

test("a query past its timeout is cancelled and rejects", async () => {
  const t0 = performance.now();
  await expect(runFluxQuery("from(bucket: \"x\")", (r) => r, { timeoutMs: 30 })).rejects.toThrow("timed out after 30 ms");
  expect(cancelled).toBe(1);
  expect(performance.now() - t0).toBeLessThan(1000);
});
