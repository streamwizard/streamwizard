import type { BrowserContext, WebSocketRoute } from "@playwright/test";

/** Supabase Realtime, which says who else has a post open. */
const REALTIME = /\/realtime\/v1\/websocket/;

/**
 * Connects to Realtime for the page. The admin's CSP lets the browser do that
 * over wss only, like on the server, and the local stack has no https. `onOpen`
 * gets every connection the page makes.
 */
export async function bridgeRealtime(context: BrowserContext, onOpen?: (page: WebSocketRoute) => void) {
  await context.routeWebSocket(REALTIME, (page) => {
    const server = new WebSocket(page.url());
    const early: (string | Buffer)[] = [];
    server.binaryType = "arraybuffer";
    server.onopen = () => early.splice(0).forEach((message) => server.send(message));
    server.onmessage = ({ data }) => page.send(typeof data === "string" ? data : Buffer.from(data as ArrayBuffer));
    server.onclose = () => void page.close().catch(() => {});
    page.onMessage((message) => (server.readyState === WebSocket.OPEN ? server.send(message) : early.push(message)));
    page.onClose(() => server.close());
    onOpen?.(page);
  });
}

/** Nobody gets through to Realtime from here on. */
export const blockRealtime = (context: BrowserContext) => context.routeWebSocket(REALTIME, (page) => void page.close());
