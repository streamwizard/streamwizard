import "server-only";

import { NextResponse } from "next/server";
import { env } from "@/lib/env";
import { VIEWER_PAGES, type ViewerPurpose } from "./paths";
import { startViewerVisit } from "./viewer-link";

/** `address` is a path of ours, or a full address at Discord. */
function goTo(request: Request, address: string): NextResponse {
  const { origin } = new URL(request.url);
  // Behind the proxy the request has an internal address.
  const site = env.NODE_ENV === "development" ? origin : (env.NEXT_PUBLIC_BASE_URL ?? origin);
  return NextResponse.redirect(new URL(address, site));
}

/** Whether the browser says that something else than our own page asked for this. */
const isFromElsewhere = ({ headers }: Request) => !["same-origin", null].includes(headers.get("sec-fetch-site"));

/**
 * The button that leaves for Discord. A link and not a server action, so that
 * it works before the page's scripts have loaded: a form may not end up at
 * another site (form-action in lib/csp.ts). It only starts from our own page,
 * where somebody has read what they are saying yes to.
 */
export const startRoute =
  (purpose: ViewerPurpose) =>
  async (request: Request): Promise<NextResponse> =>
    goTo(request, isFromElsewhere(request) ? VIEWER_PAGES[purpose] : await startViewerVisit(purpose));

/** The way back from Discord. `finish` says which page is next. */
export const callbackRoute =
  (finish: (query: URLSearchParams) => Promise<string>) =>
  async (request: Request): Promise<NextResponse> =>
    goTo(request, await finish(new URL(request.url).searchParams));
