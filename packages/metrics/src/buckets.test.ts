import { expect, test } from "bun:test";
import { ALL_BUCKETS, BUCKETS, MEASUREMENT_BUCKETS, PROD_ONLY_BUCKETS, fluxFrom } from "./buckets";

// A query over several buckets fails as a whole when one is missing, so every
// script that makes the buckets has to make all of them.

const root = `${import.meta.dir}/../../..`;
const text = (path: string) => Bun.file(`${root}/${path}`).text();
const sorted = (names: readonly string[]) => [...names].sort();
const everywhere = ALL_BUCKETS.filter((bucket) => !PROD_ONLY_BUCKETS.includes(bucket));

test("influx-setup.sh makes every bucket", async () => {
  const script = await text("scripts/influx-setup.sh");
  expect(sorted([...script.matchAll(/"([a-z-]+):\d+d"/g)].map((match) => match[1]!))).toEqual(sorted(ALL_BUCKETS));
});

test.each(["infra/dev-stack", "infra/docker/full-stack"])("%s starts with every bucket but the prod-only ones", async (stack) => {
  const loop = (await text(`${stack}/influxdb-init.sh`)).match(/^for b in (.*); do$/m)?.[1]?.split(" ") ?? [];
  const first = (await text(`${stack}/docker-compose.yml`)).match(/DOCKER_INFLUXDB_INIT_BUCKET: (\S+)/)?.[1];
  expect(sorted([...loop, first!])).toEqual(sorted(everywhere));
});

// Joined first and filtered after, Flux refuses some queries: other measurements
// in those buckets have whole numbers where this one has decimals.
test("takes the measurement out of every bucket before it joins them", () => {
  const [joined, after] = fluxFrom("http_request", "-1h").split("])");
  expect(after).toBe("");
  expect(joined!.split("from(bucket").slice(1)).toEqual(MEASUREMENT_BUCKETS.http_request.map(() => expect.stringContaining('r._measurement == "http_request"')));
});

// Both services write http_request into their own bucket. A bucket that is left
// out here is missing from the HTTP page and from the alerts, without an error.
test("HTTP requests are read from every service that writes them", () => {
  expect(MEASUREMENT_BUCKETS.http_request).toEqual(expect.arrayContaining([BUCKETS.restApi, BUCKETS.wsServer]));
});
