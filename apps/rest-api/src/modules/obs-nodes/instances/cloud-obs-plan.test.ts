import { describe, expect, it } from "bun:test";

import { launchSubscriptionId, unentitledInstanceIds, usersWhoKeepRunning } from "@/modules/obs-nodes/instances/cloud-obs-plan";

const instances = [
  { id: "i-1", user_id: "paid" },
  { id: "i-2", user_id: "revoked" },
  { id: "i-3", user_id: "paid" },
];

const nobody = async () => new Set<string>();

describe("unentitledInstanceIds", () => {
  it("lists only the instances whose user has no plan", async () => {
    expect(await unentitledInstanceIds(instances, async () => new Set(["paid"]), nobody)).toEqual(["i-2"]);
  });

  it("asks once per user, not per instance", async () => {
    let asked: string[] = [];
    await unentitledInstanceIds(instances, async (ids) => {
      asked = ids;
      return new Set();
    }, nobody);
    expect(asked.sort()).toEqual(["paid", "revoked"]);
  });

  it("skips the lookup when nothing is running", async () => {
    let called = false;
    const ids = await unentitledInstanceIds([], async () => {
      called = true;
      return new Set();
    }, nobody);
    expect(ids).toEqual([]);
    expect(called).toBe(false);
  });

  it("passes a lookup failure on instead of treating everyone as unentitled", async () => {
    await expect(
      unentitledInstanceIds(instances, async () => {
        throw new Error("db down");
      }, nobody),
    ).rejects.toThrow("db down");
  });

  it("lists a banned user's instances even with a plan, and asks only about users with one", async () => {
    let asked: string[] = [];
    const ids = await unentitledInstanceIds(instances, async () => new Set(["paid"]), async (userIds) => {
      asked = userIds;
      return new Set(["paid"]);
    });
    expect(ids).toEqual(["i-1", "i-2", "i-3"]);
    expect(asked).toEqual(["paid"]);
  });

  it("passes a failed ban lookup on instead of answering with a list", async () => {
    const failing = async () => {
      throw new Error("auth down");
    };
    await expect(unentitledInstanceIds(instances, async () => new Set(["paid"]), failing)).rejects.toThrow("auth down");
  });
});

describe("usersWhoKeepRunning", () => {
  const ask = (live: string[], extra: Partial<Parameters<typeof usersWhoKeepRunning>[1]> = {}) => {
    const askedLive: string[] = [];
    const answer = usersWhoKeepRunning(["paid", "due", "revoked"], {
      mayStart: async (ids) => new Set(ids.filter((id) => id === "paid")),
      hasPlan: async (ids) => new Set(ids.filter((id) => id !== "revoked")),
      mayBeLive: async (id) => {
        askedLive.push(id);
        return live.includes(id);
      },
      ...extra,
    });
    return { answer, askedLive };
  };

  it("keeps a past_due user's instance on only while they may be live", async () => {
    expect([...(await ask(["due"]).answer)]).toEqual(["paid", "due"]);
    expect([...(await ask([]).answer)]).toEqual(["paid"]);
  });

  it("being live keeps nothing on without a plan, and is only asked for past_due", async () => {
    const { answer, askedLive } = ask(["due", "revoked"]);
    expect((await answer).has("revoked")).toBe(false);
    expect(askedLive).toEqual(["due"]);
  });

  it.each(["mayStart", "hasPlan", "mayBeLive"])("passes a failed %s lookup on instead of answering with fewer users", async (lookup) => {
    const failing = async () => {
      throw new Error("db down");
    };
    await expect(ask(["due"], { [lookup]: failing }).answer).rejects.toThrow("db down");
  });
});

describe("launchSubscriptionId", () => {
  const lookups = (own: boolean, active: string | null) => {
    const calls: string[] = [];
    return {
      calls,
      isOwnActivePlan: async (id: string, userId: string) => {
        calls.push(`own:${id}:${userId}`);
        return own;
      },
      activePlanOf: async (userId: string) => {
        calls.push(`active:${userId}`);
        return active;
      },
    };
  };

  it("uses the user's active plan when the node sends no subscription", async () => {
    const l = lookups(false, "sub-active");
    expect(await launchSubscriptionId("u1", undefined, l)).toBe("sub-active");
    expect(await launchSubscriptionId("u1", null, l)).toBe("sub-active");
    expect(l.calls).toEqual(["active:u1", "active:u1"]);
  });

  it("refuses when the node sends no subscription and the user has no plan", async () => {
    expect(await launchSubscriptionId("u1", undefined, lookups(true, null))).toBeNull();
  });

  it("keeps a sent subscription that is the user's own active plan", async () => {
    const l = lookups(true, null);
    expect(await launchSubscriptionId("u1", "sub-sent", l)).toBe("sub-sent");
    expect(l.calls).toEqual(["own:sub-sent:u1"]);
  });

  it("refuses a sent subscription that isn't the user's active plan", async () => {
    expect(await launchSubscriptionId("u1", "sub-sent", lookups(false, "sub-active"))).toBeNull();
  });
});
