import { afterAll, beforeAll, expect, mock, test } from "bun:test";
import type { Point } from "@influxdata/influxdb-client";

const written: { bucket: string; line: string | undefined }[] = [];
const realInflux = await import("@influxdata/influxdb-client");
mock.module("@influxdata/influxdb-client", () => ({
  ...realInflux,
  InfluxDB: class {
    getWriteApi(_org: string, bucket: string) {
      return { writePoint: (point: Point) => void written.push({ bucket, line: point.toLineProtocol() }) };
    }
  },
}));
const { trackCmsEvent } = await import("./cms-metrics");
const { trackJobRun } = await import("./job-metrics");

const VARIABLES = ["INFLUXDB_URL", "INFLUXDB_TOKEN", "INFLUXDB_ORG"] as const;
const before = VARIABLES.map((name) => process.env[name]);
beforeAll(() => {
  for (const name of VARIABLES) process.env[name] = "http://influx.test";
});
afterAll(() => {
  VARIABLES.forEach((name, i) => {
    if (before[i] === undefined) delete process.env[name];
    else process.env[name] = before[i];
  });
});

test("counts an event without saying whose or on which post, also from an app with no bucket", () => {
  trackCmsEvent("save_conflict");
  expect(written).toHaveLength(1);
  expect(written[0]!.bucket).toBe("rest-api");
  expect(written[0]!.line).toMatch(/^cms_event,event=save_conflict count=1i( \d+)?$/);
});

test("an app that never called initMetrics still writes none of its other metrics", () => {
  trackJobRun("anything");
  expect(written.some((point) => point.line?.startsWith("job_run"))).toBe(false);
});
