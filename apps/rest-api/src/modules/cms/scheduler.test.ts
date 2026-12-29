import { describe, expect, it, mock } from "bun:test";
import type { CmsRevalidation } from "@repo/supabase/queries/cms/schedule";
import type { EmitPlatformEventInput } from "@repo/supabase/queries/platform/events";
import type { CmsSchedulerDeps, DueResult, RevalidateRequest } from "@/modules/cms/scheduler";

// Same process-wide mock shape as the other rest-api tests.
const reported: string[] = [];
mock.module("@repo/sentry", () => ({
  reportError: (_error: unknown, context: string) => {
    reported.push(context);
  },
}));
// Keeps the env schema out of the test: the live instance at the bottom of
// the module reads it on import.
mock.module("@/env", () => ({ env: {} }));
// The live deps import these; the tests pass their own deps. Mocked so another
// test's partial mock of @repo/supabase/queries/users/identity can't break the import.
mock.module("@repo/supabase", () => ({ supabase: {} }));
mock.module("@repo/supabase/queries/platform/events", () => ({
  getPlatformEventIdentity: async () => ({}),
  logPlatformEvent: async () => {},
}));

const { createCmsScheduler, retryDelayMs } = await import("@/modules/cms/scheduler");

const POST = "11111111-1111-4111-8111-111111111111";
const ADMIN = "22222222-2222-4222-8222-222222222222";
const NOW = Date.parse("2026-10-14T12:00:00.000Z");

function harness(overrides: Partial<CmsSchedulerDeps> & { due?: DueResult[]; retries?: CmsRevalidation[]; revisionId?: string } = {}) {
  const calls = {
    revalidated: [] as RevalidateRequest[],
    queued: [] as RevalidateRequest[],
    deleted: [] as number[],
    retriedAt: [] as [number, string][],
    logged: [] as EmitPlatformEventInput[],
    runs: 0,
    counted: [] as string[],
  };
  const deps: CmsSchedulerDeps = {
    listDue: async () => (overrides.due ?? []).map(({ content_id }) => ({ content_id, lock_version: 1, revision_id: overrides.revisionId ?? null })),
    publishPost: async (post) => overrides.due?.find((row) => row.content_id === post.content_id) ?? null,
    summary: async () => ({ type: "guide", title: "Set up alerts", slug: "set-up-alerts" }),
    missedTime: async () => "2026-10-14T11:59:00+00:00",
    revalidate: async (request) => {
      calls.revalidated.push(request);
      return true;
    },
    queue: async (request) => void calls.queued.push(request),
    claimRetries: async () => overrides.retries ?? [],
    deleteRetry: async (id) => void calls.deleted.push(id),
    retryAt: async (id, at) => void calls.retriedAt.push([id, at.toISOString()]),
    log: async (event) => void calls.logged.push(event),
    actor: async () => ({ actor_twitch_username: "jochemwhite", actor_avatar_url: null }),
    reportRun: () => void calls.runs++,
    count: (event) => void calls.counted.push(event),
    siteUrl: "https://streamwizard.org",
    now: () => NOW,
    ...overrides,
  };
  return { scheduler: createCmsScheduler(deps), calls };
}

const published: DueResult = {
  content_id: POST,
  scheduled_by: ADMIN,
  ok: true,
  error: null,
  result: {
    before: null,
    after: { id: POST, type: "guide", slug: "set-up-alerts", category_ids: [], tag_ids: [], author_ids: [] },
    first_publish: true,
  },
};

function retry(overrides: Partial<CmsRevalidation> = {}): CmsRevalidation {
  return {
    id: 7,
    tags: ["cms:list:guide"],
    before: null,
    after: null,
    mode: "immediate",
    index_now_paths: ["/guides"],
    attempts: 1,
    next_attempt_at: new Date(NOW).toISOString(),
    last_error: null,
    created_at: new Date(NOW - 60_000).toISOString(),
    ...overrides,
  };
}

describe("cms scheduler", () => {
  it("refreshes the site, pings IndexNow and logs a scheduled publish", async () => {
    const { scheduler, calls } = harness({ due: [published] });
    expect(await scheduler.tick()).toEqual({ published: 1, failed: 0, retried: 0, dropped: 0 });
    expect(calls.revalidated).toHaveLength(1);
    expect(calls.revalidated[0]!.mode).toBe("immediate");
    expect(calls.revalidated[0]!.tags).toContain(`cms:content:${POST}`);
    expect(calls.revalidated[0]!.indexNow).toEqual(["/guides/set-up-alerts", "/guides"]);
    expect(calls.logged).toEqual([
      {
        type: "content.published",
        actorUserId: ADMIN,
        payload: expect.objectContaining({
          url: "https://streamwizard.org/guides/set-up-alerts",
          first_publish: true,
          scheduled: true,
          actor_twitch_username: "jochemwhite",
        }),
      },
    ]);
  });

  it("refreshes and logs a Minecraft challenge under its own path", async () => {
    const { scheduler, calls } = harness({
      due: [
        {
          ...published,
          result: {
            before: null,
            after: {
              id: POST,
              type: "challenge",
              slug: "random-letter-blocks",
              category_ids: [],
              tag_ids: [],
              author_ids: [],
            },
            first_publish: true,
          },
        },
      ],
      summary: async () => ({ type: "challenge", title: "Random letter blocks", slug: "random-letter-blocks" }),
    });
    await scheduler.tick();
    expect(calls.revalidated[0]!.tags).toContain("cms:list:challenge");
    expect(calls.revalidated[0]!.indexNow).toEqual([
      "/minecraft-challenges/random-letter-blocks",
      "/minecraft-challenges",
    ]);
    expect(calls.logged[0]!.payload).toMatchObject({
      content_type: "challenge",
      url: "https://streamwizard.org/minecraft-challenges/random-letter-blocks",
    });
  });

  it("queues the refresh when the site doesn't confirm it", async () => {
    const { scheduler, calls } = harness({ due: [published], revalidate: async () => false });
    await scheduler.tick();
    expect(calls.queued).toHaveLength(1);
    expect(calls.logged[0]!.type).toBe("content.published");
  });

  it("refreshes the posts after one that failed halfway", async () => {
    const second = "33333333-3333-4333-8333-333333333333";
    const { scheduler, calls } = harness({
      due: [
        published,
        { ...published, content_id: second, result: { before: null, after: { id: second, type: "blog" } } },
      ],
      log: async (event) => {
        if ("content_id" in event.payload && event.payload.content_id === POST) throw new Error("log table busy");
      },
    });
    expect((await scheduler.tick()).published).toBe(2);
    expect(calls.revalidated.map((request) => request.tags.find((tag) => tag.startsWith("cms:content:")))).toEqual([
      `cms:content:${POST}`,
      `cms:content:${second}`,
    ]);
    expect(reported).toContain("cms-scheduler: handle due post");
  });

  it("refreshes a post whose title can't be read", async () => {
    const { scheduler, calls } = harness({
      due: [published],
      summary: async () => {
        throw new Error("read failed");
      },
    });
    await scheduler.tick();
    expect(calls.revalidated[0]).toMatchObject({
      mode: "immediate",
      indexNow: ["/guides/set-up-alerts", "/guides"],
    });
    expect(calls.revalidated[0]!.tags).toContain(`cms:content:${POST}`);
    expect(reported).toContain("cms-scheduler: post summary");
    // What went live says what it is, so the log doesn't have to guess.
    expect(calls.logged[0]!.payload).toMatchObject({
      content_type: "guide",
      title: null,
      slug: "set-up-alerts",
      url: "https://streamwizard.org/guides/set-up-alerts",
    });
  });

  it("doesn't guess what a post is that failed and can't be read", async () => {
    const { scheduler, calls } = harness({
      due: [{ ...published, ok: false, result: null, error: "Add at least one author." }],
      summary: async () => {
        throw new Error("read failed");
      },
    });
    await scheduler.tick();
    expect(calls.logged[0]!.payload).toMatchObject({ content_id: POST, content_type: null, title: null, slug: "" });
  });

  it("doesn't tell IndexNow about a post marked noindex", async () => {
    const after = { id: POST, type: "guide", slug: "set-up-alerts", noindex: true };
    const { scheduler, calls } = harness({
      due: [{ ...published, result: { before: null, after } }],
      retries: [retry({ tags: [], index_now_paths: [], after })],
    });
    await scheduler.tick();
    expect(calls.revalidated).toHaveLength(2);
    for (const request of calls.revalidated) {
      expect(request.tags).toContain(`cms:content:${POST}`);
      expect(request.indexNow).toEqual([]);
    }
  });

  it("logs a failed schedule without its time when that can't be read", async () => {
    const { scheduler, calls } = harness({
      due: [{ ...published, ok: false, result: null, error: "Add at least one author." }],
      missedTime: async () => {
        throw new Error("read failed");
      },
    });
    await scheduler.tick();
    expect(calls.logged[0]!.payload).toMatchObject({ title: "Set up alerts", publish_at: null });
    expect(reported).toContain("cms-scheduler: missed time");
  });

  it("logs a post the database couldn't publish, without refreshing anything", async () => {
    const { scheduler, calls } = harness({
      due: [{ ...published, ok: false, result: null, error: "cms_invalid: at least one author is required" }],
    });
    expect((await scheduler.tick()).failed).toBe(1);
    expect(calls.counted).toEqual(["schedule_failed"]);
    expect(calls.revalidated).toEqual([]);
    expect(calls.logged[0]).toMatchObject({
      type: "content.schedule_failed",
      payload: {
        error: "cms_invalid: at least one author is required",
        title: "Set up alerts",
        publish_at: "2026-10-14T11:59:00+00:00",
      },
    });
  });

  it("logs a planned update as an update, by the name it has on the site", async () => {
    const asked: boolean[] = [];
    const { scheduler, calls } = harness({
      due: [{ ...published, result: { ...(published.result as object), first_publish: false } }],
      revisionId: "44444444-4444-4444-8444-444444444444",
      summary: async (_id, update) => {
        asked.push(update);
        return { type: "guide", title: "Set up alerts", slug: "set-up-alerts" };
      },
    });
    expect((await scheduler.tick()).published).toBe(1);
    expect(asked).toEqual([true]);
    expect(calls.revalidated[0]).toMatchObject({ mode: "immediate", indexNow: ["/guides/set-up-alerts", "/guides"] });
    expect(calls.logged).toMatchObject([
      {
        type: "content.updated",
        actorUserId: ADMIN,
        payload: { url: "https://streamwizard.org/guides/set-up-alerts", minor_edit: false, scheduled: true },
      },
    ]);
  });

  it("says that a failed update was one", async () => {
    const failed = { ...published, ok: false, result: null, error: "Pick a cover image." };
    const { scheduler, calls } = harness({ due: [failed], revisionId: "44444444-4444-4444-8444-444444444444" });
    expect((await scheduler.tick()).failed).toBe(1);
    expect(calls.revalidated).toEqual([]);
    expect(calls.logged).toMatchObject([
      { type: "content.schedule_failed", payload: { update: true, error: "Pick a cover image.", publish_at: "2026-10-14T11:59:00+00:00" } },
    ]);
  });

  it("deletes a retry once the site confirms it", async () => {
    const { scheduler, calls } = harness({ retries: [retry()] });
    expect((await scheduler.tick()).retried).toBe(1);
    expect(calls.revalidated[0]).toEqual({ tags: ["cms:list:guide"], mode: "immediate", indexNow: ["/guides"] });
    expect(calls.deleted).toEqual([7]);
  });

  it("deletes the queued refresh of a post once the site confirms it", async () => {
    const due = [{ ...published, result: { ...(published.result as object), refresh_id: 31 } }];
    const { scheduler, calls } = harness({ due });
    await scheduler.tick();
    expect(calls.revalidated).toHaveLength(1);
    expect(calls.deleted).toEqual([31]);

    const failing = harness({ due, revalidate: async () => false });
    await failing.scheduler.tick();
    expect(failing.calls).toMatchObject({ deleted: [], queued: [] });
  });

  it("still logs the post when the queued refresh can't be deleted", async () => {
    const { scheduler, calls } = harness({
      due: [{ ...published, result: { ...(published.result as object), refresh_id: 31 } }],
      deleteRetry: async () => {
        throw new Error("database busy");
      },
    });
    await scheduler.tick();
    expect(calls.logged[0]!.type).toBe("content.published");
    expect(reported).toContain("cms-scheduler: delete queued refresh");
  });

  it("refreshes a post whose own caller never came back", async () => {
    const footprint = { id: POST, type: "guide", category_ids: [ADMIN], tag_ids: [], author_ids: [] };
    const left = retry({
      tags: [],
      index_now_paths: [],
      before: { ...footprint, slug: "old-name" },
      after: { ...footprint, category_ids: [], slug: "new-name" },
    });
    const { scheduler, calls } = harness({ retries: [left, { ...left, id: 8, after: null }] });
    expect((await scheduler.tick()).retried).toBe(2);
    expect(calls.revalidated[0]).toEqual({
      tags: ["cms:list:all", "cms:sitemap", `cms:content:${POST}`, "cms:list:guide", `cms:category:${ADMIN}`],
      mode: "immediate",
      indexNow: ["/guides/old-name", "/guides", "/guides/new-name"],
    });
    expect(calls.revalidated[1]!.tags).toContain(`cms:content:${POST}`);
    expect(calls.deleted).toEqual([7, 8]);
  });

  it("keeps a row for a kind of post it doesn't know yet, reports it and goes on with the next", async () => {
    const unknown = retry({ after: { id: POST, type: "podcast" } });
    const { scheduler, calls } = harness({ retries: [unknown, retry({ id: 8 })] });
    await scheduler.tick();
    expect(reported).toContain("cms-scheduler: queued refresh");
    expect(calls.revalidated).toHaveLength(1);
    expect(calls.deleted).toEqual([8]);
    expect(calls.retriedAt.map(([id]) => id)).toEqual([7]);
  });

  it("backs off a retry that failed again", async () => {
    const { scheduler, calls } = harness({ retries: [retry({ attempts: 2 })], revalidate: async () => false });
    await scheduler.tick();
    expect(calls.retriedAt).toEqual([[7, new Date(NOW + 2 * 60_000).toISOString()]]);
    expect(calls.deleted).toEqual([]);
    expect(calls.counted).toEqual([]);
  });

  it("drops a retry older than the site's own hourly refresh", async () => {
    const { scheduler, calls } = harness({
      retries: [retry({ created_at: new Date(NOW - 61 * 60_000).toISOString() })],
      revalidate: async () => false,
    });
    expect((await scheduler.tick()).dropped).toBe(1);
    expect(calls.deleted).toEqual([7]);
    expect(calls.counted).toEqual(["refresh_missed"]);
  });

  it("keeps publishing when the retry queue is broken", async () => {
    const { scheduler, calls } = harness({
      due: [published],
      claimRetries: async () => {
        throw new Error("queue down");
      },
    });
    expect((await scheduler.tick()).published).toBe(1);
    expect(calls.logged).toHaveLength(1);
    expect(reported).toContain("cms-scheduler: retry refreshes");
  });

  it("reports a run, also when nothing was due", async () => {
    const { scheduler, calls } = harness();
    await scheduler.tick();
    expect(calls.runs).toBe(1);
  });

  it("stays silent when the due posts couldn't be read", async () => {
    const { scheduler, calls } = harness({
      listDue: async () => {
        throw new Error("database down");
      },
    });
    await scheduler.tick();
    expect(calls.runs).toBe(0);
    expect(reported).toContain("cms-scheduler: publish due");
  });

  it("goes on after a post it couldn't handle, and doesn't call that a run", async () => {
    const second = "33333333-3333-4333-8333-333333333333";
    const { scheduler, calls } = harness({
      due: [published, { ...published, content_id: second }],
      publishPost: async (post) => {
        if (post.content_id === POST) throw new Error("database down");
        return { ...published, content_id: post.content_id };
      },
    });
    expect((await scheduler.tick()).published).toBe(1);
    expect(calls.logged).toMatchObject([{ payload: { content_id: second } }]);
    expect(calls.runs).toBe(0);
    expect(reported).toContain("cms-scheduler: publish due post");
  });

  it("says nothing about a post that gets another try", async () => {
    const { scheduler, calls } = harness({ due: [published], publishPost: async () => null });
    expect(await scheduler.tick()).toMatchObject({ published: 0, failed: 0 });
    expect(calls).toMatchObject({ logged: [], revalidated: [], counted: [], runs: 1 });
  });

  it("runs one tick at a time", async () => {
    let release: () => void = () => {};
    let claims = 0;
    const { scheduler } = harness({
      listDue: () =>
        new Promise((resolve) => {
          claims += 1;
          release = () => resolve([]);
        }),
    });
    const first = scheduler.tick();
    const second = scheduler.tick();
    release();
    await Promise.all([first, second]);
    expect(claims).toBe(1);
  });

  it("leaves the posts after the one it is on for the next tick when it is stopped", async () => {
    const second = "33333333-3333-4333-8333-333333333333";
    let stopped: Promise<void> | undefined;
    const { scheduler, calls } = harness({
      due: [published, { ...published, content_id: second }],
      retries: [retry()],
      actor: async () => {
        stopped = scheduler.stop();
        return { actor_twitch_username: null, actor_avatar_url: null };
      },
    });
    expect(await scheduler.tick()).toEqual({ published: 1, failed: 0, retried: 0, dropped: 0 });
    await stopped;
    expect(calls.logged.map((event) => event.type)).toEqual(["content.published"]);
    expect(calls.deleted).toEqual([]);
  });
});

describe("retryDelayMs", () => {
  it("doubles from a minute and caps at 15", () => {
    expect([1, 2, 3, 4, 5, 9].map((attempts) => retryDelayMs(attempts) / 60_000)).toEqual([1, 2, 4, 8, 15, 15]);
  });
});
