import { afterAll, expect, mock, spyOn, test } from "bun:test";
import * as client from "../query-client";
import { slowPct } from "../traefik-model";
import { queryTraefikSpeedCounts } from "./traefik-queries";

let rows: Record<string, string>[] = [];
spyOn(client, "runFluxQuery").mockImplementation(async (_flux, toPoint) => rows.map(toPoint));
afterAll(() => mock.restore());

test("the requests within each step come back per app and environment", async () => {
  const row = (env: string, le: string, count: string) => ({ app: "web-admin", env, le, _value: count });
  rows = [row("prod", "1.2", "30"), row("prod", "+Inf", "40"), row("staging", "+Inf", "5"), row("prod", "5", ""), { le: "1.2", _value: "9" }];
  const counts = await queryTraefikSpeedCounts("all");
  expect([...counts]).toEqual([
    ["prod:web-admin", { "1.2": 30, "+Inf": 40 }],
    ["staging:web-admin", { "+Inf": 5 }],
  ]);
  expect(slowPct(counts.get("prod:web-admin")!)).toBe(25);
});
