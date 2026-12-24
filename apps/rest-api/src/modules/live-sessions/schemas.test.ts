import { describe, expect, it } from "bun:test";
import { createLiveSessionSchema, LATENCY_MAX_MS_ERROR, LATENCY_MS_ERROR } from "./schemas";

const ID = "4e440000-0000-4000-8000-0000000000a1";
const accepts = (body: unknown) => createLiveSessionSchema.safeParse(body).success;

describe("createLiveSessionSchema", () => {
  it("takes an optional key id and strips other fields, a raw stream key among them", () => {
    expect(createLiveSessionSchema.parse({})).toEqual({});
    expect(createLiveSessionSchema.parse({ stream_key_id: ID, stream_key: "sk-raw", user_id: "someone-else" })).toEqual(
      {
        stream_key_id: ID,
      },
    );
    for (const stream_key_id of ["", "sk-raw", 1, null]) expect(accepts({ stream_key_id })).toBe(false);
    expect(accepts(null)).toBe(false);
  });

  it("takes an optional region of 1 to 32 lowercase letters, digits and dashes", () => {
    expect(createLiveSessionSchema.parse({ region: "eu-west" })).toEqual({ region: "eu-west" });
    expect(accepts({ region: "a".repeat(32) })).toBe(true);
    for (const region of ["", "a".repeat(33), "EU-West", "eu_west", "eu west", "eu.west", 7, null]) {
      expect(accepts({ region })).toBe(false);
    }
  });

  it("takes an optional whole latency_ms from 800 to 10000", () => {
    for (const latency_ms of [800, 5000, 10_000])
      expect(createLiveSessionSchema.parse({ latency_ms })).toEqual({ latency_ms });
    for (const latency_ms of [799, 10_001, 2000.5, "2000", null, Number.NaN, Infinity]) {
      expect(createLiveSessionSchema.safeParse({ latency_ms }).error?.issues[0]?.message).toBe(LATENCY_MS_ERROR);
    }
  });

  it("takes an optional whole latency_max_ms from 800 to 10000", () => {
    for (const latency_max_ms of [800, 5000, 10_000]) {
      expect(createLiveSessionSchema.parse({ latency_max_ms })).toEqual({ latency_max_ms });
    }
    for (const latency_max_ms of [799, 10_001, 5000.5, "5000", null, Number.NaN, Infinity]) {
      expect(createLiveSessionSchema.safeParse({ latency_max_ms }).error?.issues[0]?.message).toBe(
        LATENCY_MAX_MS_ERROR,
      );
    }
  });

  it("refuses a latency_max_ms below latency_ms, not one equal to it", () => {
    expect(accepts({ latency_ms: 2000, latency_max_ms: 2000 })).toBe(true);
    const { error } = createLiveSessionSchema.safeParse({ latency_ms: 3000, latency_max_ms: 2999 });
    expect(error?.issues).toMatchObject([{ path: ["latency_max_ms"], message: LATENCY_MAX_MS_ERROR }]);
  });
});
