import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { TextProblem } from "@repo/cms/agent/agent-text";
import { AttemptLimiter } from "@/lib/attempt-limiter";
import { parseUuid } from "@/lib/node-schemas";
import { AGENT_KEY_REFUSED, agentKeyAuth, type AgentKeyAuthDeps } from "@/middleware/agent-key-auth";
import { checkDraft, createDraft, listDrafts, readDraft, type DraftStore } from "@/modules/cms-drafts/drafts";
import { listQuerySchema, newDraftSchema, shapeProblems, type NewDraft } from "@/modules/cms-drafts/schemas";

// /api/cms-drafts: for an admin's AI agent, with a key that admin made in
// web-admin. It can read posts, have a text checked and add a draft for a
// person to read. Nothing here publishes, changes or deletes a post, and there
// is no setting that would turn that on. Guide: docs/cms-agents.md.

/** Requests a minute per key, reads included. Writes have their own limit in the database. */
const REQUESTS_PER_MINUTE = 120;
/** A guide of fifty sections fits a few times over. */
const MAX_BODY_BYTES = 512 * 1024;

export interface CmsDraftDeps extends Pick<AgentKeyAuthDeps, "find" | "onUsed"> {
  store: DraftStore;
}

const refuse = (c: Context, problems: TextProblem[]) =>
  c.json({ error: "Nothing was stored. Fix the problems and send it again.", problems }, 422);

export function createCmsDraftRoutes({ store, find, onUsed }: CmsDraftDeps): Hono {
  const routes = new Hono();
  const limiter = new AttemptLimiter({ windowMs: 60 * 1000 });
  routes.use("*", agentKeyAuth({ find, onUsed, limiter, limit: REQUESTS_PER_MINUTE }));
  const limitBody = bodyLimit({
    maxSize: MAX_BODY_BYTES,
    onError: (c) => c.json({ error: "That's too large. Up to 512 kB fits." }, 413),
  });

  /** The text in the body, or the answer that says what is wrong with its shape. */
  const readBody = async (c: Context): Promise<{ input: NewDraft } | { response: Response }> => {
    const parsed = newDraftSchema.safeParse(await c.req.json().catch(() => null));
    return parsed.success ? { input: parsed.data } : { response: refuse(c, shapeProblems(parsed.error)) };
  };

  routes.get("/", async (c) => {
    const query = listQuerySchema.safeParse(c.req.query());
    if (!query.success) return c.json({ error: "Check the filters.", problems: shapeProblems(query.error) }, 400);
    return c.json(await listDrafts(store, query.data));
  });

  routes.post("/check", limitBody, async (c) => {
    const body = await readBody(c);
    if ("response" in body) return body.response;
    return c.json(await checkDraft(store, body.input));
  });

  routes.post("/", limitBody, async (c) => {
    const body = await readBody(c);
    if ("response" in body) return body.response;
    const result = await createDraft(store, c.get("agentKey").id, body.input);
    switch (result.kind) {
      case "created":
        return c.json({ id: result.id, status: "draft", reviewState: "requested" }, 201);
      case "problems":
        return refuse(c, result.problems);
      case "key_refused":
        return c.json(AGENT_KEY_REFUSED, 401);
      case "too_many_writes":
        c.header("Retry-After", String(result.retryAfterS));
        return c.json({ error: `This key wrote 60 times in the last hour. Try again in ${result.retryAfterS} seconds.` }, 429);
    }
  });

  routes.get("/:id", async (c) => {
    const id = parseUuid(c.req.param("id"));
    const draft = id && (await readDraft(store, id));
    if (!draft) return c.json({ error: "There is no such post." }, 404);
    if (draft === "too_new") return c.json({ error: "This post can't be read right now. Try again in a few minutes." }, 503);
    return c.json(draft);
  });

  return routes;
}
