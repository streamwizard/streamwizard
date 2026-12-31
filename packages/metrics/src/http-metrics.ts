import { Point } from "@influxdata/influxdb-client";
import { pushPoint } from "./influx-client";

const EXPECTED = "expectedAnswer";

export function trackHttpRequest(method: string, route: string, status: number, durationMs: number, app: string, expected = false): void {
  const point = new Point("http_request")
    .tag("service", app)
    .tag("method", method.toUpperCase())
    .tag("route", route)
    .tag("status", String(status))
    .floatField("duration_ms", durationMs);
  if (expected) point.tag("expected", "true");
  pushPoint(point);
}

/** For a 4xx or 5xx that is a normal answer to a caller that keeps asking: it is still counted as a request, not as an error. */
export function markExpectedAnswer(c: { set(key: string, value: unknown): void }): void {
  c.set(EXPECTED, true);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function metricsMiddleware(app = "rest-api"): (c: any, next: () => Promise<void>) => Promise<void> {
  return async (c, next) => {
    const start = performance.now();
    await next();
    trackHttpRequest(c.req.method, c.req.routePath ?? c.req.path, c.res.status, performance.now() - start, app, c.get(EXPECTED) === true);
  };
}
