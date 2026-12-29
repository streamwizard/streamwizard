import { afterEach, expect, mock, test } from "bun:test";
import { RECONNECT_GRACE_MS, SESSION_MAX_MS, ViewerSessions } from "./selkies-viewer-sessions";
import type { Ticket } from "./ws-tickets";

let clock = 1_000_000;
const sessions = new ViewerSessions(() => clock);
afterEach(() => {
  clock = 1_000_000;
  sessions.sweep();
});

const close = () => {};
const ticket: Ticket = { userId: "user-1", scope: "selkies", instanceId: "inst-1", expiresAt: 0 };

test("a session is bound to its instance", () => {
  sessions.start("tok-a", ticket, "obs-instance-inst-1");
  expect(sessions.get("tok-a", "inst-1")?.containerName).toBe("obs-instance-inst-1");
  expect(sessions.get("tok-a", "inst-2")).toBeNull();
  expect(sessions.get("unknown", "inst-1")).toBeNull();
});

test("an idle session dies after the reconnect grace", () => {
  sessions.start("tok-b", ticket, "c");
  clock += RECONNECT_GRACE_MS;
  expect(sessions.get("tok-b", "inst-1")).not.toBeNull();
  clock += 1;
  expect(sessions.get("tok-b", "inst-1")).toBeNull();
});

test("an open socket keeps it alive; the grace restarts when the last one closes", () => {
  const s = sessions.start("tok-c", ticket, "c");
  sessions.socketOpened(s, close);
  clock += RECONNECT_GRACE_MS * 10;
  expect(sessions.get("tok-c", "inst-1")).not.toBeNull();

  sessions.socketClosed(s, close);
  clock += RECONNECT_GRACE_MS - 1;
  expect(sessions.get("tok-c", "inst-1")).not.toBeNull();
  clock += 2;
  expect(sessions.get("tok-c", "inst-1")).toBeNull();
});

test("the hard cap closes the sockets that are still open, once", () => {
  const s = sessions.start("tok-d", ticket, "c");
  const [video, gone] = [mock(() => {}), mock(() => {})];
  sessions.socketOpened(s, video);
  sessions.socketOpened(s, gone);
  sessions.socketClosed(s, gone);
  clock += SESSION_MAX_MS;
  sessions.sweep();
  expect(video).not.toHaveBeenCalled();

  clock += 1;
  sessions.sweep();
  sessions.sweep();
  expect(video).toHaveBeenCalledTimes(1);
  expect(gone).not.toHaveBeenCalled();
  expect(sessions.get("tok-d", "inst-1")).toBeNull();
});

test("a request after the hard cap closes them too, before the next sweep", () => {
  const video = mock(() => {});
  sessions.socketOpened(sessions.start("tok-h", ticket, "c"), video);
  clock += SESSION_MAX_MS + 1;
  expect(sessions.get("tok-h", "inst-1")).toBeNull();
  expect(video).toHaveBeenCalledTimes(1);
});

test("end() drops a session and its sockets at once", () => {
  const video = mock(() => {});
  sessions.socketOpened(sessions.start("tok-e", ticket, "c"), video);
  sessions.end("tok-e");
  expect(video).toHaveBeenCalledTimes(1);
  expect(sessions.get("tok-e", "inst-1")).toBeNull();
});

test("sweep removes dead sessions", () => {
  const own = new ViewerSessions(() => clock);
  own.start("tok-f", ticket, "c");
  own.start("tok-g", ticket, "c");
  expect(own.size).toBe(2);
  clock += RECONNECT_GRACE_MS + 1;
  own.sweep();
  expect(own.size).toBe(0);
  own.dispose();
});
