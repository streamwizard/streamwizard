// A Discord and a table of posts in memory, for the tests of clips and recaps.

const MINUTE_MS = 60_000;
/** What Discord calls a channel that is gone, and one the bot can't see. */
export const CHANNEL_GONE = { status: 404, code: 10003 };
export const NO_ACCESS = { status: 403, code: 50001 };
export const DISCORD_DOWN = { status: 503, code: 0 };

interface SentMessage {
  id: string;
  channelId: string;
  nonce: string;
  body: { content?: string } & Record<string, unknown>;
}

/** Discord's channels. The same nonce twice gives the message that is there already, as `enforce_nonce` does. */
export function fakeChannels() {
  const messages: SentMessage[] = [];
  const answers = new Map<string, { status: number; code: number }>();
  const requests: string[] = [];

  const fetch = async (url: string, init: RequestInit = {}): Promise<Response> => {
    const channelId = /^https:\/\/discord\.com\/api\/v10\/channels\/(\d+)\/messages$/.exec(url)?.[1];
    if (!channelId || init.method !== "POST") throw new Error(`Not a new message: ${init.method} ${url}`);
    requests.push(channelId);
    const answer = answers.get(channelId);
    if (answer) return Response.json({ message: "No", code: answer.code }, { status: answer.status });

    const { nonce, enforce_nonce, ...body } = JSON.parse(String(init.body));
    const known = enforce_nonce ? messages.find((sent) => sent.channelId === channelId && sent.nonce === nonce) : undefined;
    const message = known ?? { id: `${700 + messages.length}`, channelId, nonce, body };
    if (!known) messages.push(message);
    return Response.json({ id: message.id, channel_id: channelId });
  };
  return {
    fetch: fetch as typeof globalThis.fetch,
    messages,
    /** The channel of every request, also the refused ones. */
    requests,
    /** What Discord says from now on in a channel. Null: it takes messages again. */
    answer: (channelId: string, answer: { status: number; code: number } | null) => {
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
    if (isAgain && row.first_tried_at && isPast(row.first_tried_at, 3)) {
      Object.assign(row, { state: "failed", claimed_at: null });
    } else {
      Object.assign(row, { state: "sending", claimed_at: now, attempts: row.attempts + 1, first_tried_at: row.first_tried_at ?? now });
    }
    return { ...row };
  },
  posted(row: PostState, messageId: string): void {
    if (["sending", "failed"].includes(row.state)) Object.assign(row, { state: "posted", message_id: messageId, claimed_at: null });
  },
  later(row: PostState, at: Date): void {
    Object.assign(row, { next_attempt_at: at.toISOString(), claimed_at: null });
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
