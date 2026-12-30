import type { InviteCrowd } from "@repo/supabase/queries/discord/servers/invites";
import { serialized } from "@/lib/serialized";
import { EVENT_LATE_MS } from "./decide";
import { type DecidedJoin, InviteLedger, type Joiner } from "./ledger";
import type { Link, Links } from "./link-uses";

/** What Discord said about a server's links. Anything it didn't say (no answer, a rate limit) is thrown. */
export type LinkList = { links: Links } | "not_allowed" | "not_in_server";

export interface InviteTrackerDeps {
  /** Whether this server has the invite tracker on right now. */
  isOn(guildId: string): Promise<boolean>;
  listLinks(guildId: string): Promise<LinkList>;
  /** Whether a link of this channel that went off the list was most likely used up. */
  tellsLastUse(guildId: string, channelId: string): boolean;
  /** False while the connection to Discord is down: joins are still to come then, all at once. */
  isConnected(guildId: string): boolean;
  /** Says on the dashboard what is missing, or that it is there again. */
  showAccess(guildId: string, canCount: boolean): Promise<void>;
  saveList(guildId: string, links: Links, askedAt: Date): Promise<void>;
  saveLink(guildId: string, link: Link, source?: "voice"): Promise<void>;
  linkGone(guildId: string, code: string, at: Date): Promise<void>;
  /** Which link somebody came through is clear, or never will be. Comes right away, before it is saved. */
  onDecided?(guildId: string, join: DecidedJoin): void;
  saveJoin(guildId: string, join: DecidedJoin): Promise<void>;
  /** Comes after the joins of these people. When one of those isn't saved, this saves nothing, and they stay unknown. */
  saveCrowd(guildId: string, crowd: InviteCrowd): Promise<void>;
  /** Only for a streamer's server. */
  saveLeave(guildId: string, discordUserId: string, at: Date): Promise<void>;
  /** Milliseconds to wait before asking Discord again after this error. */
  retryAfter(error: unknown): number;
  onError(error: unknown, guildId: string): void;
  now(): number;
  sleep(ms: number): Promise<void>;
}

interface Server {
  ledger: InviteLedger;
  /** The links of temporary voice channels. */
  voice: Set<string>;
  /** The uses per link as they are in the database, or null when we don't know. */
  saved: Map<string, number> | null;
  saveDue: boolean;
  running: Promise<void> | null;
}

/**
 * The count can come after the join event, so asking at once is too early. The
 * very first list waits too: a use that only shows up after it has to be of
 * somebody we saw join, and not of who came in just before we started.
 */
const FIRST_WAIT_MS = 1000;
/** More people keep coming in: ask less and less often. Whoever joins in between is in the next list. */
const WAITS_MS = [1000, 1000, 1000, 2000, 3000, 5000];
/** A server with many links gives a long answer. Never spend more than a quarter of the time on asking. */
const REST_PER_LOOK = 3;
/** Somebody joined and no count went up. Once more, so a count that is late isn't taken for the next person's. */
const LATE_COUNT_WAIT_MS = 3000;
/** Whoever waits longer than this is written down as unknown, so a crash can't lose more than this. */
const MAX_WAIT_MS = 60_000;
const RETRY_WAIT_MAX_MS = 60_000;
const RECONNECT_WAIT_MS = 2000;
/** Tries to save something, with the wait after each. */
const SAVE_RETRY_WAITS_MS = [1000, 5000];
const STOP_MS = 5000;
const REFRESH_MS = 10_000;

/**
 * Keeps track of which link everybody came in through, for all servers that
 * have it on. One line of work per server: people who join while it is busy
 * go along with the next look, so a raid costs a few requests and not one per
 * person.
 */
export function createInviteTracker(deps: InviteTrackerDeps) {
  const servers = new Map<string, Server>();
  /** What is on its way to the database. */
  const saving = new Set<Promise<boolean>>();
  let stopping = false;
  let stopNow: () => void = () => {};
  const stopped = new Promise<void>((resolve) => (stopNow = resolve));

  function track(guildId: string): Server {
    const known = servers.get(guildId);
    if (known) return known;
    const voice = new Set<string>();
    const ledger = new InviteLedger((code) => (voice.has(code) ? "voice" : code));
    const server: Server = { ledger, voice, saved: null, saveDue: true, running: null };
    servers.set(guildId, server);
    return server;
  }

  /** Tries a few times. False when it didn't work out. */
  async function tryToSave(guildId: string, work: () => Promise<void>): Promise<boolean> {
    for (const wait of [...SAVE_RETRY_WAITS_MS, null]) {
      try {
        await work();
        return true;
      } catch (error) {
        if (wait === null || stopping) {
          deps.onError(error, guildId);
          return false;
        }
        await deps.sleep(wait);
      }
    }
    return false;
  }

  /** One thing after the other per server: a leave comes after its join. */
  function save(guildId: string, work: () => Promise<void>): Promise<boolean> {
    const next = serialized(`invites:${guildId}`, () => tryToSave(guildId, work));
    saving.add(next);
    void next.then(() => saving.delete(next));
    return next;
  }

  /** For what an event says about a link: a server we follow can have it off since a moment ago. */
  const saveWhenOn = (guildId: string, work: () => Promise<void>) =>
    save(guildId, async () => {
      if (await deps.isOn(guildId)) await work();
    });

  const saveJoins = (guildId: string, joins: DecidedJoin[]) => {
    for (const join of joins) {
      deps.onDecided?.(guildId, join);
      void save(guildId, () => deps.saveJoin(guildId, join));
    }
  };

  function saveLinks(guildId: string, server: Server, links: Links, found: Link[], askedAt: number): void {
    if (server.saveDue) {
      server.saveDue = false;
      if (isSame(server.saved, links)) return;
      server.saved = new Map([...links.values()].map((link) => [link.code, link.uses]));
      void save(guildId, () => deps.saveList(guildId, links, new Date(askedAt))).then((saved) => {
        if (!saved) server.saved = null;
      });
      return;
    }
    // Only the new ones: the counts can wait for the next full save.
    for (const link of found) void save(guildId, () => deps.saveLink(guildId, link));
  }

  /** One look at the list. Answers how long to wait for the next one, or null when there is nothing left to find out. */
  async function look(guildId: string, server: Server, secondTry: boolean): Promise<{ wait: number; late: boolean } | null> {
    if (!(await deps.isOn(guildId))) {
      forget(guildId);
      return null;
    }
    if (!deps.isConnected(guildId)) return { wait: RECONNECT_WAIT_MS, late: false };
    const askedAt = deps.now();
    const list = await deps.listLinks(guildId);
    const answeredAt = deps.now();
    if (list === "not_in_server") {
      forget(guildId);
      return null;
    }
    if (list === "not_allowed") {
      if (servers.get(guildId) !== server) return null;
      saveJoins(guildId, server.ledger.reset());
      server.saveDue = false;
      server.saved = null;
      await deps.showAccess(guildId, false);
      return null;
    }
    // A join that is in these counts can still be on its way to us.
    await deps.sleep(EVENT_LATE_MS);
    if (servers.get(guildId) !== server) return null;
    if (!deps.isConnected(guildId)) return { wait: RECONNECT_WAIT_MS, late: false };

    const { decided, crowd, found, short } = server.ledger.look(list.links, {
      askedAt,
      answeredAt,
      tellsLastUse: (channelId) => deps.tellsLastUse(guildId, channelId),
    });
    const firstOrRepair = server.saveDue;
    saveLinks(guildId, server, list.links, found, askedAt);
    saveJoins(guildId, decided);
    if (crowd) void save(guildId, () => deps.saveCrowd(guildId, crowd));
    if (!server.ledger.waiting) for (const code of server.voice) if (!server.ledger.known?.has(code)) server.voice.delete(code);
    if (firstOrRepair) await deps.showAccess(guildId, true);

    const late = short && !secondTry;
    if (!server.ledger.waiting && !late) return null;
    const wait = late ? LATE_COUNT_WAIT_MS : WAITS_MS[Math.min(server.ledger.looksTaken, WAITS_MS.length - 1)]!;
    return { wait: Math.max(wait, (answeredAt - askedAt) * REST_PER_LOOK), late };
  }

  async function follow(guildId: string, server: Server): Promise<void> {
    let next: { wait: number; late: boolean } | null = { wait: server.ledger.waiting || !server.ledger.known ? FIRST_WAIT_MS : 0, late: false };
    let failures = 0;
    while (next) {
      await Promise.race([deps.sleep(next.wait), stopped]);
      if (servers.get(guildId) !== server) return;
      try {
        next = await look(guildId, server, next.late);
        failures = 0;
      } catch (error) {
        // No answer says nothing about the links: whoever waits, waits on.
        failures++;
        if (failures === 1) deps.onError(error, guildId);
        next = { wait: Math.min(Math.max(deps.retryAfter(error), 1000 * 2 ** failures), RETRY_WAIT_MAX_MS), late: false };
      }
      saveJoins(guildId, server.ledger.overdue(stopping ? Infinity : deps.now() - MAX_WAIT_MS));
      if (stopping) return;
    }
  }

  function start(guildId: string, server: Server): Promise<void> {
    server.running ??= follow(guildId, server).finally(() => {
      server.running = null;
      // Somebody joined, or asked for a full look, in the very last moment.
      if ((server.ledger.waiting || server.saveDue) && servers.get(guildId) === server && !stopping) void start(guildId, server);
    });
    return server.running;
  }

  /** The switch went off, or the server isn't one we count for any more. What was counted stays. */
  function forget(guildId: string): void {
    servers.delete(guildId);
  }

  /** The server when it has the tracker on. One we follow already is there at once: the comparison needs everybody. */
  async function find(guildId: string): Promise<Server | null> {
    const known = servers.get(guildId);
    if (known) return known;
    try {
      return (await deps.isOn(guildId)) ? track(guildId) : null;
    } catch (error) {
      deps.onError(error, guildId);
      return null;
    }
  }

  async function joined(guildId: string, joiner: Joiner): Promise<void> {
    const arrivedAt = deps.now();
    if (stopping && !servers.get(guildId)?.running) return;
    // One we follow is told at once: the same person can be gone again right after.
    const server = servers.get(guildId) ?? (await find(guildId));
    if (!server) return;
    server.ledger.join(joiner, arrivedAt);
    void start(guildId, server);
  }

  return {
    joined,
    forget,

    /**
     * Somebody left. Also for servers that have the tracker off: the person's
     * id is only kept while they are in the server. Call it at once, before
     * the same person can be back. False when it couldn't be saved.
     */
    async left(guildId: string, discordUserId: string): Promise<boolean> {
      const at = new Date(deps.now());
      if (servers.get(guildId)?.ledger.leave(discordUserId, at)) return true;
      return save(guildId, () => deps.saveLeave(guildId, discordUserId, at));
    },

    linkMade(guildId: string, link: Link): void {
      servers.get(guildId)?.ledger.linkMade(link, deps.now());
      void saveWhenOn(guildId, () => deps.saveLink(guildId, link));
    },

    /** A link the bot made for somebody's temporary voice channel. */
    async voiceLinkMade(guildId: string, link: Link): Promise<void> {
      const madeAt = deps.now();
      const server = await find(guildId);
      if (!server) return;
      server.voice.add(link.code);
      server.ledger.linkMade(link, madeAt);
      await save(guildId, () => deps.saveLink(guildId, link, "voice"));
    },

    linkDeleted(guildId: string, code: string): void {
      const at = deps.now();
      servers.get(guildId)?.ledger.linkDeleted(code, at);
      void saveWhenOn(guildId, () => deps.linkGone(guildId, code, new Date(at)));
    },

    /**
     * Looks at all links of a server: when the tracker was just switched on,
     * when the bot starts, and now and then so nothing stays wrong for long.
     * Does nothing when it is off. Doesn't wait for people who keep coming in.
     */
    async refresh(guildId: string): Promise<void> {
      if (stopping) return;
      const server = track(guildId);
      server.saveDue = true;
      await Promise.race([start(guildId, server), stopped, deps.sleep(REFRESH_MS)]);
    },

    /** Events may have been missed: the counts from before say nothing about who joins next. */
    async startOver(guildId: string): Promise<void> {
      const server = servers.get(guildId);
      if (server) saveJoins(guildId, server.ledger.reset());
      forget(guildId);
      await this.refresh(guildId);
    },

    /** Runs after everything that is already waiting to be saved for this server. */
    afterSaving: save,

    /** Every server it follows right now. */
    servers: (): string[] => [...servers.keys()],
    follows: (guildId: string): boolean => servers.has(guildId),

    /** Takes one last look for whoever is waiting, saves everything and stops. */
    async stop(): Promise<void> {
      stopping = true;
      stopNow();
      const finish = async () => {
        await Promise.all([...servers.values()].map((server) => server.running));
        await Promise.all(saving);
      };
      await Promise.race([finish(), deps.sleep(STOP_MS)]);
    },
  };
}

export type InviteTracker = ReturnType<typeof createInviteTracker>;

const isSame = (saved: ReadonlyMap<string, number> | null, links: Links): boolean =>
  saved !== null && saved.size === links.size && [...links.values()].every((link) => saved.get(link.code) === link.uses);
