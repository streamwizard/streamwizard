import type { createBrowserClient } from "@repo/supabase/next/client";
import { NOT_KNOWN, presenceTopic, readOthers, TYPING_MS, type OtherPerson, type OthersHere } from "./others-here";
import { openTabs } from "./open-tabs";

// Says on a post's private Realtime channel that it is open here, and hears
// who else has it open. It only informs: nothing waits for it, and when
// Realtime can't be reached the editor doesn't notice.

type Client = ReturnType<typeof createBrowserClient>;
type Channel = ReturnType<Client["channel"]>;

/** Someone who reloads or loses the connection for a moment doesn't leave and come back for the others. */
export const LEAVE_MS = 10_000;
/** How long what was last heard still counts after this connection is gone. */
export const LOST_MS = 15_000;
/** Realtime's own code tries again every few seconds. After this long it won't help. */
export const STUCK_MS = 60_000;
/** The wait before another try with a new channel, when the last one just failed too. */
export const RETRY_MS = 3 * 60_000;
const FIRST_RETRY_MS = 2_000;
/** The server can renew the session without this page hearing of it. The session is renewed over a minute before it ends. */
const TOKEN_MS = 60_000;

export interface Presence {
  /** Something was typed. For every key, so it does next to nothing. */
  typed: () => void;
  close: () => void;
}

export interface PresenceOptions {
  loadClient?: () => Promise<Client>;
  /** Connected, and still not let in. */
  onRefused?: () => void;
  now?: () => number;
}

// Loaded after the editor, which doesn't need it.
const loadBrowserClient = async () => (await import("@repo/supabase/next/client")).createBrowserClient();

const reportRefused = () =>
  void import("@sentry/nextjs")
    .then((sentry) => sentry.captureMessage("Can't join the channel that says who has a post open", "warning"))
    .catch(() => {});

export function openPresence(
  contentId: string,
  show: (here: OthersHere) => void,
  { loadClient = loadBrowserClient, onRefused = reportRefused, now = Date.now }: PresenceOptions = {},
): Presence {
  let closed = false;
  let client: Client | null = null;
  let channel: Channel | null = null;

  const people = new Map<string, OtherPerson>();
  const leaving = new Map<string, ReturnType<typeof setTimeout>>();
  let known = false;
  let shown = JSON.stringify(NOT_KNOWN);

  let typedAt = -TYPING_MS;
  /** What the channel was told last. Null: nothing yet. */
  let said: boolean | null = null;
  let joined = false;

  let idle: ReturnType<typeof setTimeout> | undefined;
  let lost: ReturnType<typeof setTimeout> | undefined;
  let stuck: ReturnType<typeof setTimeout> | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let retriedAt = -RETRY_MS;
  let reported = false;

  const tell = () => {
    const here: OthersHere = { people: [...people.values()], known };
    const next = JSON.stringify(here);
    if (next === shown) return;
    shown = next;
    show(here);
  };

  // --- What this page says -------------------------------------------------------------

  // Only when it changes: Realtime counts every message, once for each person who gets it.
  const say = () => {
    const editing = now() - typedAt < TYPING_MS;
    if (!joined || !channel || editing === said) return;
    said = editing;
    void channel.track({ editing }).catch(() => {});
  };

  const rest = () => {
    const left = typedAt + TYPING_MS - now();
    idle = left > 0 ? setTimeout(rest, left) : undefined;
    if (!idle) say();
  };

  const typed = () => {
    typedAt = now();
    if (idle || closed) return;
    idle = setTimeout(rest, TYPING_MS);
    say();
  };

  // --- What it hears ------------------------------------------------------------------

  const hear = (others: OtherPerson[]) => {
    clearTimeout(lost);
    lost = undefined;
    // After a gap this long the old list is worth nothing.
    if (!known) people.clear();
    known = true;
    const here = new Set(others.map(({ id }) => id));
    for (const person of others) {
      people.set(person.id, person);
      clearTimeout(leaving.get(person.id));
      leaving.delete(person.id);
    }
    for (const id of people.keys()) {
      if (here.has(id) || leaving.has(id)) continue;
      const leave = () => {
        leaving.delete(id);
        people.delete(id);
        tell();
      };
      leaving.set(id, setTimeout(leave, LEAVE_MS));
    }
    tell();
  };

  const lose = () => {
    joined = false;
    lost ??= setTimeout(() => {
      known = false;
      tell();
    }, LOST_MS);
  };

  // --- The connection -----------------------------------------------------------------

  const drop = () => {
    const old = channel;
    channel = null;
    joined = false;
    clearTimeout(stuck);
    stuck = undefined;
    if (old) void client?.removeChannel(old).catch(() => {});
  };

  const again = () => {
    drop();
    if (closed) return;
    const soon = now() - retriedAt >= RETRY_MS;
    retriedAt = now();
    clearTimeout(retry);
    retry = setTimeout(() => void join(), soon ? FIRST_RETRY_MS : RETRY_MS);
  };

  const giveUp = () => {
    if (client?.realtime.isConnected() && !reported) {
      reported = true;
      onRefused();
    }
    retriedAt = now();
    again();
  };

  const join = async () => {
    try {
      client ??= await loadClient();
      const { data } = await client.auth.getSession();
      if (closed) return;
      if (!data.session) return again();
      const me = data.session.user.id.toLowerCase();
      await client.realtime.setAuth();
      // One that is still being left has this name too, and can't be joined again.
      const topic = presenceTopic(contentId);
      const left = client.getChannels().find((other) => other.topic === `realtime:${topic}`);
      if (left) await client.removeChannel(left);
      if (closed) return;

      const tabs = openTabs();
      const mine = client.channel(topic, { config: { private: true, presence: { key: me } } });
      channel = mine;
      mine
        .on("presence", { event: "join" }, tabs.joined)
        .on("presence", { event: "leave" }, tabs.left)
        .on("presence", { event: "sync" }, () => {
          if (channel === mine) hear(readOthers(tabs.all(mine.presenceState()), me));
        })
        .subscribe((state) => {
          if (channel !== mine) return;
          if (state === "SUBSCRIBED") {
            clearTimeout(stuck);
            stuck = undefined;
            joined = true;
            // The server starts with nothing for every new connection.
            tabs.clear();
            said = null;
            say();
            return;
          }
          lose();
          // The server ended it: Realtime's own code doesn't try again then.
          if (state === "CLOSED") again();
          else stuck ??= setTimeout(giveUp, STUCK_MS);
        });
    } catch {
      again();
    }
  };

  // Sends nothing while the token is the same.
  const token = setInterval(() => {
    if (channel) void client?.realtime.setAuth().catch(() => {});
  }, TOKEN_MS);

  void join();

  return {
    typed,
    close: () => {
      closed = true;
      clearInterval(token);
      for (const timer of [idle, lost, stuck, retry, ...leaving.values()]) clearTimeout(timer);
      drop();
    },
  };
}
