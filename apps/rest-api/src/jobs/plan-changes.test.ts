import { afterAll, beforeEach, describe, expect, it, mock, spyOn } from "bun:test";

mock.module("@repo/supabase", () => ({ supabase: {} }));
const server = await import("@repo/posthog/server");
const queries = await import("@repo/supabase/queries/subscriptions/plan-changes");
const track = spyOn(server, "trackServer").mockReturnValue(undefined);
const take = spyOn(queries, "takePlanChanges");
const { sendPlanChanges } = await import("./plan-changes");

const envBefore = process.env.APP_ENV;
afterAll(() => {
  if (envBefore === undefined) delete process.env.APP_ENV;
  else process.env.APP_ENV = envBefore;
  track.mockRestore();
  take.mockRestore();
});

const change = (n: number, email = "streamer@example.com") => ({
  user_id: `user-${n}`,
  email,
  plan: "big",
  previous_plan: "small",
  reason: "granted" as const,
});

beforeEach(() => {
  process.env.APP_ENV = "staging";
  track.mockClear();
  take.mockReset().mockResolvedValue([]);
});

describe("plan changes", () => {
  it("sends each change once, without the email address", async () => {
    take.mockResolvedValueOnce([change(1), change(2, "someone@amrio.nl")]);
    expect(await sendPlanChanges(new AbortController().signal)).toBe(2);
    const properties = { plan: "big", previous_plan: "small", reason: "granted" };
    // An internal one is marked, and trackServer leaves it out.
    expect(track.mock.calls).toEqual([
      ["user-1", "plan_changed", properties, { internal: false }],
      ["user-2", "plan_changed", properties, { internal: true }],
    ] as never);
  });

  it("goes on until everything is taken, and stops when it has to", async () => {
    take.mockResolvedValueOnce(Array.from({ length: 200 }, (_, n) => change(n)));
    take.mockResolvedValueOnce([change(200)]);
    expect(await sendPlanChanges(new AbortController().signal)).toBe(201);
    expect(take).toHaveBeenCalledTimes(2);
    expect(await sendPlanChanges(AbortSignal.abort())).toBe(0);
    expect(take).toHaveBeenCalledTimes(2);
  });

  it("leaves the changes for a server that sends events", async () => {
    process.env.APP_ENV = "development";
    take.mockResolvedValueOnce([change(1)]);
    expect(await sendPlanChanges(new AbortController().signal)).toBe(0);
    expect(take).not.toHaveBeenCalled();
  });
});
