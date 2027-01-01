import type { SpanJSON } from "@sentry/core";

// The SDK describes every request on its span: the address with the query
// string, the body and the IP address of the visitor. A query string holds
// Twitch ids and search texts, so a span keeps the address without it.

/** Fields that are left out of a span as a whole. */
const DROPPED_FIELD =
  /^(?:http\.(?:query|fragment|client_ip|request\.body\..+)|url\.(?:query|fragment|path\.parameter\..+)|params\..+|client\.(?:address|port)|net\.(?:peer|host)\.ip|net\.sock\.peer\.addr|network\.peer\.address|user\.(?!id$).+)$/;

/** An address, with or without its host and a method in front: "GET /clips?after=1". */
const ADDRESS_WITH_QUERY = /^((?:[A-Z]+ )?(?:https?:\/)?\/[^\s?#]*)[?#]\S*$/;

export function withoutQuery(value: string): string {
  return value.replace(ADDRESS_WITH_QUERY, "$1");
}

/** Changes the span itself: the SDK sends the one it passed in. */
export function cleanSpan<T extends Pick<SpanJSON, "data" | "description">>(span: T): T {
  if (span.description) span.description = withoutQuery(span.description);
  for (const [key, value] of Object.entries(span.data)) {
    if (DROPPED_FIELD.test(key)) delete span.data[key];
    else if (typeof value === "string") span.data[key] = withoutQuery(value);
  }
  return span;
}
