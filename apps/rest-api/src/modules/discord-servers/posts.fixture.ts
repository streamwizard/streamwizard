import { DiscordPermission } from "@repo/discord-api/permissions";

// A Discord and a table of posts in memory, for the tests of clips and recaps.

const MINUTE_MS = 60_000;
const BOT_ID = "111111111111111111";
/** A token as Discord makes them: it starts with the bot's own id. */
export const BOT_TOKEN = `${Buffer.from(BOT_ID).toString("base64")}.x.y`;

/** Discord's answer about a new message. `isPosted`: it is there all the same, only the answer is no good. */
interface Answer {
  status: number;
  code: number;
  isPosted?: boolean;
}
/** What Discord calls a channel that is gone, and one the bot can't see. */
export const CHANNEL_GONE: Answer = { status: 404, code: 10003 };
export const NO_ACCESS: Answer = { status: 403, code: 50001 };
export const DISCORD_DOWN: Answer = { status: 503, code: 0 };
export const ANSWER_LOST: Answer = { ...DISCORD_DOWN, isPosted: true };

const PATH = /^https:\/\/discord\.com\/api\/v10\/channels\/(\w+)\/([^?]+)/;

/** Discord knows a nonce for a few minutes. */
export const isNonceKnown = ({ sentAt }: { sentAt: number }): boolean => Date.now() - sentAt < 5 * MINUTE_MS;

/** Discord gives every component a number of its own when it came without one. */
const numbered = (component: object, index: number) => ({ id: index + 1, ...component });

/** How Discord lists the messages of a channel: the newest first, and nothing of the nonce they were sent with. */
export function listMessages(url: string, messages: { id: string; sentAt: number; body: Record<string, unknown> }[]): Response {
  const before = new URL(url).searchParams.get("before");
  const upTo = before ? messages.findIndex((message) => message.id === before) : messages.length;
  const page = messages.slice(0, upTo).reverse().slice(0, 100);
  return Response.json(
    page.map(({ id, sentAt, body }) => ({
      ...{ id, content: body.content ?? "", components: Array.isArray(body.components) ? body.components.map(numbered) : [] },
      ...{ author: { id: body.author ?? BOT_ID }, timestamp: new Date(sentAt).toISOString() },
    })),
  );
}

interface SentMessage {
  id: string;
  channelId: string;
  nonce: string;
  sentAt: number;
  body: { content?: string } & Record<string, unknown>;
}

/** Discord's channels. The same nonce twice gives the message that is there already, as `enforce_nonce` does. */
export function fakeChannels() {
  const messages: SentMessage[] = [];
  const answers = new Map<string, Answer>();
  const requests: string[] = [];
  const published: string[] = [];
  const rules = {
    /** Without this Discord shows the bot nothing of what was said before. */
    canReadHistory: true,
    /** Discord publishes nothing more in this hour. */
    hourIsFull: false,
  };

  const fetch = async (url: string, init: RequestInit = {}): Promise<Response> => {
    const [, channelId, what = ""] = PATH.exec(url) ?? [];
    const [, crossposted] = /^messages\/(\w+)\/crosspost$/.exec(what) ?? [];
    if (crossposted) {
      if (rules.hourIsFull) return Response.json({ message: "slow down", retry_after: 1800 }, { status: 429 });
      published.push(crossposted);
      return Response.json({ id: crossposted });
    }
    const isPost = init.method === "POST" && what === "messages";
    if (!channelId || !(isPost || what === "messages" || what.startsWith("permissions/"))) {
      throw new Error(`Not a request about a post: ${init.method} ${url}`);
    }
    requests.push(isPost ? channelId : `look ${channelId}`);
    const answer = answers.get(channelId);
    const refusal = answer && Response.json({ message: "No", code: answer.code }, { status: answer.status });
    if (refusal && !(isPost && answer.isPosted)) return refusal;
    if (what.startsWith("permissions/")) {
      return Response.json({ permissions: String(rules.canReadHistory ? DiscordPermission.ReadMessageHistory : 0) });
    }
    const inChannel = messages.filter((message) => message.channelId === channelId);
    if (!isPost) return listMessages(url, rules.canReadHistory ? inChannel : []);

    const { nonce, enforce_nonce, ...body } = JSON.parse(String(init.body));
    const known = enforce_nonce ? inChannel.find((sent) => sent.nonce === nonce && isNonceKnown(sent)) : undefined;
    const message = known ?? { id: `${700 + messages.length}`, channelId, nonce, sentAt: Date.now(), body };
    if (!known) messages.push(message);
    return refusal ?? Response.json({ id: message.id, channel_id: channelId });
  };
  return {
    fetch: fetch as typeof globalThis.fetch,
    messages,
    /** The messages that went to the servers that follow their channel. */
    published,
    rules,
    /** The channel of every request, also the refused ones. "look <channel>" for one that only reads. */
    requests,
    /** What Discord says from now on in a channel. Null: it takes messages again. */
    answer: (channelId: string, answer: Answer | null) => {
      if (answer) answers.set(channelId, answer);
      else answers.delete(channelId);
    },
  };
}

interface PostState {
  state: string;
  claimed_at: string | null;
  attempts: number;
  first_tried_at: string | null;
  next_attempt_at: string;
  message_id: string | null;
}

const isPast = (at: string, minutes = 0) => Date.parse(at) + minutes * MINUTE_MS <= Date.now();

/** What a claimed post goes through, the way the claim_discord_*_posts() functions and the queries of the posts do it. */
export const postStates = {
  /** The next state of a row that a pass asks for, or null when it isn't its turn. Changes the row. */
  claim<Row extends PostState>(row: Row, isDue: boolean): Row | null {
    const isAgain =
      row.state === "sending" && isPast(row.next_attempt_at) && (row.claimed_at === null || isPast(row.claimed_at, 1));
    if (!isAgain && !(row.state === "waiting" && isDue)) return null;
    const now = new Date().toISOString();
    const first_tried_at = row.attempts === 0 ? now : row.first_tried_at;
    Object.assign(row, { state: "sending", claimed_at: now, attempts: row.attempts + 1, first_tried_at });
    return { ...row };
  },
  posted(row: PostState, messageId: string): void {
    if (["sending", "failed"].includes(row.state)) Object.assign(row, { state: "posted", message_id: messageId, claimed_at: null });
  },
  later(row: PostState, at: Date): void {
    Object.assign(row, { next_attempt_at: at.toISOString(), claimed_at: null });
  },
  notThere(row: PostState, { attempts }: Pick<PostState, "attempts">, at: Date): void {
    if (row.state !== "sending" || row.attempts !== attempts) return;
    Object.assign(row, { attempts: 0, next_attempt_at: at.toISOString(), claimed_at: null });
  },
  failed(row: PostState): void {
    if (row.state === "sending") Object.assign(row, { state: "failed", claimed_at: null });
  },
};

interface OpenProblem {
  guildId: string;
  feature: string;
  code: string;
  subjectId?: string;
}

/** The problems on the dashboard, with the queries that keep them. */
export function fakeProblems() {
  let open: Required<OpenProblem>[] = [];
  const isSame = (a: OpenProblem, b: OpenProblem) =>
    a.guildId === b.guildId && a.feature === b.feature && a.code === b.code && (a.subjectId ?? "") === (b.subjectId ?? "");
  return {
    list: (): string[] => open.map(({ guildId, subjectId, code }) => [guildId, subjectId, code].filter(Boolean).join(" ")),
    listProblems: async (_: unknown, guildId: string) =>
      open.filter((row) => row.guildId === guildId).map(({ feature, code, subjectId }) => ({ feature, code, subject_id: subjectId })) as never,
    reportProblem: async (_: unknown, { guildId, feature, code, subjectId = "" }: OpenProblem) => {
      const problem = { guildId, feature, code, subjectId };
      if (!open.some((row) => isSame(row, problem))) open.push(problem);
    },
    clearProblems: async (_: unknown, which: Partial<OpenProblem>) => {
      open = open.filter((row) => !isSame(row, { ...row, ...which }));
    },
  };
}
