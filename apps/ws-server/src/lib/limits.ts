// How much one connection, one user or one address may ask of this server.
// All the numbers are here; Bun.serve, the websocket handlers and the upgrade
// read them.

const KB = 1024;

/**
 * The largest message a socket may send, also when it comes in parts. Bun
 * closes the connection on a larger one. It is one number for every role, so
 * it fits the largest sender: the Twitch bot, whose chat message full of emotes
 * is about 40 KB and whose user-state value is at most 16 KB. The switcher's
 * and the ingest nodes' frames are a few KB. Overlays, dashboards, consumers
 * and monitors only listen.
 */
export const MAX_MESSAGE_BYTES = 256 * KB;

/**
 * What may wait for one connection that reads slower than we send. Past it the
 * connection is closed; every client of ours dials again. About a thousand
 * ordinary events.
 */
export const MAX_UNSENT_BYTES = 1024 * KB;

/** The body of an /internal/* request. The largest is an auto switcher config, about 70 KB with every scene filled in. */
export const MAX_REQUEST_BYTES = 1024 * KB;

/**
 * Open subscriber sockets of one user: one per browser source in OBS and in
 * Cloud OBS, a few per dashboard tab, the deck and the phone. After a dropped
 * connection the old sockets stay for up to two minutes next to the new ones,
 * so this is more than twice what a large setup uses.
 */
export const MAX_SOCKETS_PER_USER = 100;

/** Open sockets of one overlay link: the same overlay as a source in several scenes, on more than one computer. */
export const MAX_SOCKETS_PER_OVERLAY = 20;

/**
 * Subscriber dials from one address in a minute. A restart of this server makes
 * every overlay behind an address dial at once, also when a whole Cloud OBS
 * node shares it, so it holds more than one user's sockets.
 */
export const MAX_DIALS_PER_MINUTE = 120;

/** Dials with a missing or wrong token from one address in a minute. After that every dial from it waits. */
export const MAX_BAD_TOKENS_PER_MINUTE = 20;
