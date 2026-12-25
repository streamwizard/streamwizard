import { DiscordErrorCode, type DiscordMessageComponent } from "@repo/discord-api";
import { isNonceKnown, listMessages } from "../posts.fixture";

// A Discord in memory for the tests of the alerts: it answers the requests of
// @repo/discord-api, and keeps what stands in each channel.

const API = "https://discord.com/api/v10";
/** The Discord account that added the bot. */
export const ADDED_BY = "500";

interface SentBody {
  components: DiscordMessageComponent[];
  allowed_mentions: { parse?: string[]; roles?: string[] };
  nonce?: string;
  enforce_nonce?: boolean;
}

export interface ShownMessage {
  id: string;
  channelId: string;
  nonce?: string;
  sentAt: number;
  /** Everything it says, line by line. */
  text: string;
  /** Who it pinged when it was posted. */
  pinged: string[];
  /** The address of its large picture. */
  picture: string | null;
  edits: number;
  body: Record<string, unknown>;
}

function textsIn(components: readonly unknown[]): string[] {
  return (components as { type: number; content?: string; components?: unknown[] }[]).flatMap((component) =>
    component.type === 10 ? [component.content ?? ""] : textsIn(component.components ?? []),
  );
}

function pictureIn(components: DiscordMessageComponent[]): string | null {
  const card = components.find((component) => component.type === 17);
  const gallery = card?.components.find((component) => component.type === 12);
  return gallery?.items[0]?.media.url ?? null;
}

const refuse = (status: number, code: number) => Response.json({ message: "Refused", code }, { status });
export function createFakeDiscord() {
  const shown = {
    messages: [] as ShownMessage[],
    /** Every request, as "POST c1". */
    requests: [] as string[],
  };
  const rules = {
    /** Channels where the bot may not post. */
    closed: new Set<string>(),
    deletedChannels: new Set<string>(),
    /** What the bot may do in a channel: every permission as a bit set. */
    permissions: "0",
    /** The same for the account that added the bot. "unknown": Discord doesn't answer. */
    adderPermissions: "0",
    /** Who owns the servers. An owner may do everything. */
    owner: ADDED_BY,
    roles: [] as { id: string; mentionable: boolean }[],
    /**
     * Answers this instead of doing it. "lost": it is done, but the answer never comes. "unsure": it is done, but the
     * answer is an error. "ignored": nothing happens at all.
     */
    instead: (_method: string, _channelId: string): Response | "lost" | "unsure" | "ignored" | null => null,
  };
  let count = 0;
  const held: { arrived: () => void; released: Promise<void> }[] = [];
  const stuck = Promise.withResolvers<void>();
  /** A request that nobody ever answers: how a process that stops halfway leaves its work. */
  const never = () => {
    stuck.resolve();
    return new Promise<Response>(() => {});
  };

  function change(method: string, url: string, body: SentBody): Response {
    const [, channelId = "", messageId] = /\/channels\/(\w+)\/messages(?:\/(\w+))?/.exec(url) ?? [];
    if (rules.deletedChannels.has(channelId)) return refuse(404, DiscordErrorCode.UnknownChannel);
    if (rules.closed.has(channelId)) return refuse(403, DiscordErrorCode.MissingPermissions);
    if (method === "GET") return listMessages(url, shown.messages.filter((message) => message.channelId === channelId));
    if (method === "POST") {
      const isSame = (message: ShownMessage) => message.nonce === body.nonce && isNonceKnown(message);
      const same = body.enforce_nonce ? shown.messages.find(isSame) : undefined;
      if (same) return Response.json({ id: same.id });
      const { parse = [], roles = [] } = body.allowed_mentions;
      const message = { id: `80000000000000000${++count}`, channelId, nonce: body.nonce, sentAt: Date.now(), pinged: [...parse, ...roles], edits: 0 };
      const says = { text: textsIn(body.components).join("\n"), picture: pictureIn(body.components) };
      shown.messages.push({ ...message, ...says, body: { components: body.components } });
      return Response.json({ id: message.id });
    }
    const message = shown.messages.find(({ id }) => id === messageId);
    if (!message) return refuse(404, DiscordErrorCode.UnknownMessage);
    if (method === "DELETE") {
      shown.messages = shown.messages.filter((other) => other !== message);
      return new Response(null, { status: 204 });
    }
    Object.assign(message, { text: textsIn(body.components).join("\n"), picture: pictureIn(body.components), edits: message.edits + 1 });
    return Response.json({ id: message.id });
  }

  async function answer(url: string, init: RequestInit = {}): Promise<Response> {
    if (!url.startsWith(API)) throw new Error(`A request to somewhere else: ${url}`);
    const method = init.method ?? "GET";
    const path = url.slice(API.length);
    if (/^\/guilds\/\d+\/roles$/.test(path)) return Response.json(rules.roles);
    const [, channelId = "", rest = ""] = /^\/channels\/(\w+)\/(.+)$/.exec(path) ?? [];
    if (/^\/guilds\/\d+(\?|$)/.test(path)) return Response.json({ owner_id: rules.owner });
    if (rest.startsWith("permissions/member/")) {
      const permissions = rest.endsWith(`/${ADDED_BY}`) ? rules.adderPermissions : rules.permissions;
      return permissions === "unknown" ? new Response("<html>", { status: 502 }) : Response.json({ permissions });
    }

    shown.requests.push(`${method} ${channelId}`);
    const instead = rules.instead(method, channelId);
    if (instead instanceof Response) return instead;
    if (instead === "ignored") return never();
    const hold = method === "PATCH" ? held.shift() : undefined;
    hold?.arrived();
    await hold?.released;
    const response = change(method, url, init.body ? JSON.parse(String(init.body)) : {});
    if (instead === "unsure") return new Response("<html>", { status: 502 });
    return instead === "lost" ? never() : response;
  }

  return {
    rules,
    answer,
    requests: shown.requests,
    /** Keeps the next edit under way until `release`, to put something else in between. */
    holdNextEdit: () => {
      const [arrived, released] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
      held.push({ arrived: arrived.resolve, released: released.promise });
      return { arrived: arrived.promise, release: released.resolve };
    },
    /** Resolves once a request will never be answered. */
    stuck: stuck.promise,
    /** What stands in a channel now, oldest first. */
    in: (channelId: string) => shown.messages.filter((message) => message.channelId === channelId),
    /** Somebody deletes everything in a channel. */
    clear: (channelId: string) => void (shown.messages = shown.messages.filter((message) => message.channelId !== channelId)),
  };
}

export type FakeDiscord = ReturnType<typeof createFakeDiscord>;
