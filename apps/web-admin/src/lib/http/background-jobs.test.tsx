import { afterAll, beforeEach, describe, expect, it, mock, spyOn } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

const SECRET = "s".repeat(40);
let answer: () => Response = () => new Response();
const asked: string[] = [];
const restApi = Bun.serve({
  port: 0,
  fetch(request) {
    asked.push(`${new URL(request.url).pathname} ${request.headers.get("authorization")}`);
    return answer();
  },
});

const realEnv = { ...(await import("@/lib/env")) };
const env: Record<string, string | undefined> = {};
mock.module("@/lib/env", () => ({ ...realEnv, env }));
const { getBackgroundJobs } = await import("@/lib/http/background-jobs");
const { BackgroundJobs } = await import("@/components/http/background-jobs");
const warn = spyOn(console, "warn").mockImplementation(() => {});

afterAll(async () => {
  mock.module("@/lib/env", () => realEnv);
  warn.mockRestore();
  await restApi.stop(true);
});
beforeEach(() => {
  asked.length = 0;
  Object.assign(env, { STREAMWIZARD_API_URL: `${restApi.url.origin}/`, REST_API_INTERNAL_SECRET: SECRET });
});

const text = (markup: string) => markup.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

describe("rest-api's background jobs on the API page", () => {
  it("shows the off ones first, with what they need", async () => {
    answer = () =>
      Response.json({
        jobs: [
          { name: "plan-changes", on: true, needs: [] },
          { name: "banned-accounts", on: false, needs: ["BANNED_ACCOUNT_DELETION_ENABLED=true"] },
        ],
      });
    const jobs = await getBackgroundJobs();
    expect(asked).toEqual([`/internal/jobs Bearer ${SECRET}`]);
    expect(jobs?.map((job) => job.name)).toEqual(["banned-accounts", "plan-changes"]);

    const page = text(renderToStaticMarkup(<BackgroundJobs jobs={jobs} />));
    expect(page).toContain("1 of 2 are off.");
    expect(page).toContain("banned-accounts Off BANNED_ACCOUNT_DELETION_ENABLED=true plan-changes On —");
  });

  it("says that the list is missing instead of failing the page", async () => {
    for (const bad of [new Response("Not found", { status: 404 }), Response.json({ jobs: "none" })]) {
      answer = () => bad;
      expect(await getBackgroundJobs()).toBeNull();
    }
    Object.assign(env, { REST_API_INTERNAL_SECRET: undefined });
    expect(await getBackgroundJobs()).toBeNull();
    expect(asked).toHaveLength(2);
    expect(text(renderToStaticMarkup(<BackgroundJobs jobs={null} />))).toContain("give the list");
  });
});
