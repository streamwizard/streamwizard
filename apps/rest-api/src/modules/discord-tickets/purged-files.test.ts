import { beforeEach, describe, expect, it, mock } from "bun:test";

// Same process-wide mock shape as the other rest-api tests.
let reported: string[] = [];
mock.module("@repo/sentry", () => ({
  reportError: (_error: unknown, context: string) => {
    reported.push(context);
  },
}));
// Keeps the env schema (and R2 credentials) out of the test.
mock.module("@/lib/r2", () => ({ r2: null }));
mock.module("@repo/supabase", () => ({ supabase: {} }));

const { createPurgedTicketFilesSweeper, MAX_TICKETS_PER_SWEEP } = await import("@/modules/discord-tickets/purged-files");

/** Keeps a ticket on the list until it is stamped, like the query does. */
function harness(ticketIds: string[], overrides: { deleteFolder?: (prefix: string) => Promise<void> } = {}) {
  const waiting = ticketIds.map((id) => ({ id, guild_id: "guild-1" }));
  const steps: string[] = [];
  const limits: number[] = [];
  const sweeper = createPurgedTicketFilesSweeper({
    list: async (limit) => {
      limits.push(limit);
      return waiting.slice(0, limit);
    },
    deleteFolder: async (prefix) => {
      await overrides.deleteFolder?.(prefix);
      steps.push(`folder ${prefix}`);
      return 2;
    },
    markPurged: async (ticketId) => {
      steps.push(`stamp ${ticketId}`);
      waiting.splice(waiting.findIndex((ticket) => ticket.id === ticketId), 1);
    },
  });
  return { sweeper, waiting, steps, limits };
}

beforeEach(() => {
  reported = [];
});

describe("files of purged Discord tickets", () => {
  it("deletes the ticket's own folder, then stamps the ticket", async () => {
    const { sweeper, steps, waiting } = harness(["t1"]);
    expect(await sweeper.sweep()).toEqual({ tickets: 1, files: 2, failed: 0 });
    expect(steps).toEqual(["folder discord-tickets/guild-1/t1/", "stamp t1"]);
    expect(waiting).toEqual([]);
  });

  it("asks for at most the cap", async () => {
    const { sweeper, limits } = harness([]);
    expect(await sweeper.sweep()).toEqual({ tickets: 0, files: 0, failed: 0 });
    expect(limits).toEqual([MAX_TICKETS_PER_SWEEP]);
  });

  it("leaves a ticket unstamped when its folder can't be deleted, and goes on with the rest", async () => {
    const { sweeper, steps, waiting } = harness(["t1", "t2", "t3"], {
      deleteFolder: async (prefix) => {
        if (!prefix.includes("/t3/")) throw new Error("storage down");
      },
    });
    expect(await sweeper.sweep()).toEqual({ tickets: 1, files: 2, failed: 2 });
    expect(steps).toEqual(["folder discord-tickets/guild-1/t3/", "stamp t3"]);
    expect(waiting.map((ticket) => ticket.id)).toEqual(["t1", "t2"]);
    // One report for the pass, not one per ticket.
    expect(reported).toEqual(["discord-ticket-files.remove"]);
  });

  it("tries a ticket again on the next pass", async () => {
    let storageUp = false;
    const { sweeper, waiting } = harness(["t1"], {
      deleteFolder: async () => {
        if (!storageUp) throw new Error("storage down");
      },
    });
    expect(await sweeper.sweep()).toEqual({ tickets: 0, files: 0, failed: 1 });
    storageUp = true;
    expect(await sweeper.sweep()).toEqual({ tickets: 1, files: 2, failed: 0 });
    expect(waiting).toEqual([]);
  });

  it("deletes nothing when the list can't be read", async () => {
    const deleted: string[] = [];
    const sweeper = createPurgedTicketFilesSweeper({
      list: async () => {
        throw new Error("database down");
      },
      deleteFolder: async (prefix) => deleted.push(prefix),
      markPurged: async (ticketId) => void deleted.push(ticketId),
    });
    await expect(sweeper.sweep()).rejects.toThrow("database down");
    expect(deleted).toEqual([]);
  });
});
