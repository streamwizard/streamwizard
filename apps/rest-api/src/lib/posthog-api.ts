import { z } from "zod";

/** PostHog's REST API, for reading numbers back and deleting. Events go out through `@repo/posthog/server` instead. */

/** Long enough for a slow query, short enough that a hung one ends today. */
const REQUEST_TIMEOUT_MS = 60_000;

export interface PostHogApiConfig {
  /** PostHog's app host (https://eu.posthog.com), not the ingestion host. */
  host: string;
  projectId: string;
  /** A personal API key. Which scopes it needs depends on the calls. */
  apiKey: string;
}

/** PostHog answered with an error status. The body is not kept: it can echo the request. */
export class PostHogApiError extends Error {
  constructor(
    readonly status: number,
    path: string,
  ) {
    super(`PostHog answered ${path} with status ${status}`);
    this.name = "PostHogApiError";
  }
}

/** Rows as arrays, in the order of the SELECT. */
const queryAnswerSchema = z.object({ results: z.array(z.unknown()) });

export function createPostHogApi(config: PostHogApiConfig, fetchFn: typeof fetch = fetch) {
  const project = `${config.host.replace(/\/$/, "")}/api/projects/${encodeURIComponent(config.projectId)}/`;

  /** `path` is below the project, with its closing slash: `query/`. */
  async function post(path: string, body: unknown): Promise<unknown> {
    const res = await fetchFn(project + path, {
      method: "POST",
      headers: { Authorization: `Bearer ${config.apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!res.ok) throw new PostHogApiError(res.status, path);
    return res.json();
  }

  /** The rows of a HogQL query, each checked. `name` only labels the query in PostHog's own query log. */
  async function query<T extends z.ZodType>(name: string, hogql: string, row: T): Promise<z.infer<T>[]> {
    const answer = await post("query/", { query: { kind: "HogQLQuery", query: hogql }, name });
    return z.array(row).parse(queryAnswerSchema.parse(answer).results);
  }

  return { post, query };
}
