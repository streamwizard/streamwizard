import { describe, expect, test } from "bun:test";
import { markerHandler } from "./marker";
import { ctx, httpError, scope, servicesWith } from "./test-kit";

const services = (createMarker: () => Promise<unknown>) => servicesWith({ markers: { createMarker } });

describe("marker step", () => {
  test("offline (Helix 404) is a skip that says why, not a failure", async () => {
    const result = await markerHandler.run({ config: { description: "" }, scope, ctx, services: services(async () => Promise.reject(httpError(404))) });
    expect(result).toEqual({ skip: "Markers only work while you're live.", note: "marker_not_live" });
  });

  test("live adds the marker", async () => {
    const result = await markerHandler.run({ config: { description: "" }, scope, ctx, services: services(async () => ({ id: "m1" })) });
    expect(result).toEqual({ ok: true, message: "Added a stream marker" });
  });
});
