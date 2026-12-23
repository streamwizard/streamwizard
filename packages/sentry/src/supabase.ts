import { SupabaseClient } from "@supabase/supabase-js";
import { supabaseIntegration } from "@supabase/sentry-js-integration";

// The integration describes each query with its filter values and the row it
// writes. Those hold names, emails, Twitch ids and overlay tokens, and Sentry
// only ever gets the StreamWizard user id. So every payload it makes passes
// through here first, and keeps only what tells queries apart: the operator and
// column of each filter, and the names of the columns it writes.

/** `eq(user_id, 1234)` becomes `eq(user_id)`; a filter without a plain column keeps its operator. */
function filterShape(filter: unknown): string {
  const [, operator, column] = /^([\w.]+)\((?:([\w.]+),)?/.exec(String(filter)) ?? [];
  if (!operator) return "filter";
  return column ? `${operator}(${column})` : operator;
}

const queryShape = (query: unknown): string[] => (Array.isArray(query) ? query.map(filterShape) : []);
const bodyShape = (body: unknown): string[] => (body && typeof body === "object" ? Object.keys(body) : []);

type Fields = Record<string, unknown>;

/** Replaces the query and body fields that are present, and leaves the rest alone. */
function withoutValues(fields: Fields | undefined, queryKey: string, bodyKey: string): Fields | undefined {
  if (!fields) return fields;
  const shaped = { ...fields };
  if (queryKey in shaped) shaped[queryKey] = queryShape(shaped[queryKey]);
  if (bodyKey in shaped) shaped[bodyKey] = bodyShape(shaped[bodyKey]);
  return shaped;
}

/** The parts of a Sentry SDK the integration uses. */
interface SentrySdk {
  SEMANTIC_ATTRIBUTE_SENTRY_ORIGIN: string;
  SEMANTIC_ATTRIBUTE_SENTRY_OP: string;
  startInactiveSpan: (options: never) => unknown;
  captureException: (error: unknown, hint?: never) => unknown;
  addBreadcrumb: (breadcrumb: never) => unknown;
}

export function createSupabaseIntegration(sentry: SentrySdk) {
  const shapesOnly = {
    SEMANTIC_ATTRIBUTE_SENTRY_ORIGIN: sentry.SEMANTIC_ATTRIBUTE_SENTRY_ORIGIN,
    SEMANTIC_ATTRIBUTE_SENTRY_OP: sentry.SEMANTIC_ATTRIBUTE_SENTRY_OP,
    startInactiveSpan: (span: { attributes?: Fields }) =>
      sentry.startInactiveSpan({ ...span, attributes: withoutValues(span.attributes, "db.query", "db.body") } as never),
    captureException: (error: unknown, hint?: { contexts?: { supabase?: Fields } }) =>
      sentry.captureException(error, {
        ...hint,
        contexts: { ...hint?.contexts, supabase: withoutValues(hint?.contexts?.supabase, "query", "body") },
      } as never),
    addBreadcrumb: (breadcrumb: { data?: Fields }) =>
      sentry.addBreadcrumb({ ...breadcrumb, data: withoutValues(breadcrumb.data, "query", "body") } as never),
  };
  return supabaseIntegration(SupabaseClient, shapesOnly, { tracing: true, breadcrumbs: true, errors: true });
}

// The SDK's own fetch tracking records request URLs, and a query's filters are
// in there too: /rest/v1/<table>?user_id=eq.1234.
const REST_QUERY = /(\/rest\/v1\/[^\s?"'#]*)\?[^\s"']*/g;

export function redactRestQuery(value: string): string {
  return value.includes("/rest/v1/") ? value.replace(REST_QUERY, "$1?[filters]") : value;
}

const QUERY_ATTRIBUTES = ["http.query", "url.query"];

/** The query attributes to drop from a span or breadcrumb about a Supabase request. */
export function restQueryAttributes(fields: object): string[] {
  const present = QUERY_ATTRIBUTES.filter((key) => key in fields);
  if (present.length === 0) return present;
  return Object.values(fields).some((value) => typeof value === "string" && value.includes("/rest/v1/")) ? present : [];
}
