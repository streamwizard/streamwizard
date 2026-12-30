import type { InviteExtras, SavedInviteExtras } from "@repo/supabase/queries/discord/servers/invite-extras";
import type { DiscordInviteLink, InviteStat } from "@repo/supabase/queries/discord/servers/invites";

export interface JoinCount {
  joined: number;
  /**
   * How many of them we know one by one. When people come in at the same moment
   * and not all through the same link, only the number per link is known.
   */
  followed: number;
  /** Out of `followed`: nobody can say it of the others. */
  stillHere: number;
}

/** One line of the invites page. */
export interface InviteRow extends JoinCount {
  /** Null: the links people made for a voice channel, all together. */
  code: string | null;
  /** `forgotten`: a link that is gone and of which only the joins are left. */
  kind: "link" | "ours" | "vanity" | "voice" | "forgotten";
  name: string | null;
  channelId: string | null;
  inviterId: string | null;
  /** It doesn't work any more. Who came in through it still counts. */
  gone: boolean;
  /** What whoever joins with it gets. */
  extras: Pick<InviteExtras, "roleId" | "welcomeText"> | null;
}

export interface InviteOverview {
  /** The links that brought people in, the best one first. */
  ranked: InviteRow[];
  /** Links that nobody came in with yet and that have a name, do something, or were made on our page. Newest first. */
  waiting: InviteRow[];
  /** The other ones that work and brought nobody in. */
  quiet: InviteRow[];
  /** Joins nobody knows the link of. */
  unknown: JoinCount;
}

const KIND_OF_SOURCE = { discord: "link", dashboard: "ours", vanity: "vanity", voice: "voice" } as const;

const NOTHING: JoinCount = { joined: 0, followed: 0, stillHere: 0 };

const linkRow = (link: DiscordInviteLink, count: JoinCount, extras: InviteRow["extras"]): InviteRow => ({
  code: link.code,
  kind: KIND_OF_SOURCE[link.source as keyof typeof KIND_OF_SOURCE] ?? "link",
  name: link.name,
  channelId: link.channel_id,
  inviterId: link.inviter_discord_user_id,
  gone: link.gone_at !== null,
  extras,
  ...count,
});

/** A line without a link of its own. */
const looseRow = (kind: "voice" | "forgotten", code: string | null, count: JoinCount): InviteRow => ({
  code,
  kind,
  name: null,
  channelId: null,
  inviterId: null,
  gone: kind === "forgotten",
  extras: null,
  ...count,
});

/** Puts the counts (best first) and the links together, for the page. */
export function inviteOverview(
  links: readonly DiscordInviteLink[],
  stats: readonly InviteStat[],
  allExtras: readonly SavedInviteExtras[] = [],
): InviteOverview {
  const extrasOf = new Map(allExtras.map(({ code, roleId, welcomeText }) => [code, { roleId, welcomeText }]));
  const rowOf = (link: DiscordInviteLink, count: JoinCount) => linkRow(link, count, extrasOf.get(link.code) ?? null);
  const byCode = new Map(links.map((link) => [link.code, link]));
  const ranked: InviteRow[] = [];
  let unknown = NOTHING;

  for (const { code, source, joined, still_here: stillHere, in_crowds } of stats) {
    const count = { joined, followed: joined - in_crowds, stillHere };
    if (code !== null) {
      const link = byCode.get(code);
      ranked.push(link ? rowOf(link, count) : looseRow("forgotten", code, count));
    } else if (source === "voice") ranked.push(looseRow("voice", null, count));
    else unknown = count;
  }

  const counted = new Set(ranked.map((row) => row.code));
  const unused = links
    // One that is gone only shows while it has a role or a text, to say that those do nothing now.
    // The links of voice channels only show as one line together.
    .filter((link) => (link.gone_at === null || extrasOf.has(link.code)) && link.source !== "voice" && !counted.has(link.code))
    .map((link) => rowOf(link, NOTHING));
  const isTheirPick = (row: InviteRow) => row.name !== null || row.extras !== null || row.kind === "ours";
  return { ranked, waiting: unused.filter(isTheirPick), quiet: unused.filter((row) => !isTheirPick(row)), unknown };
}

/** Whether there is anything to show, also when the counting is off. */
export const hasInvites = ({ ranked, waiting, quiet, unknown }: InviteOverview): boolean =>
  unknown.joined > 0 || [ranked, waiting, quiet].some((rows) => rows.length > 0);

/** Whether some of them came in at the same moment as others, so we don't know who of them stayed. */
export const hasCrowd = ({ joined, followed }: JoinCount): boolean => followed < joined;

/**
 * The links that brought in the most people: more than one when they are equal.
 * `isSure`: nobody else can be first or next to them, also when everybody we
 * know no link of came through the same one.
 */
export function mostJoined({ ranked, unknown }: Pick<InviteOverview, "ranked" | "unknown">): { best: InviteRow[]; isSure: boolean } {
  const most = ranked[0]?.joined ?? 0;
  const second = ranked[1]?.joined ?? 0;
  return {
    best: ranked.filter((row) => row.joined === most),
    isSure: unknown.joined === 0 || most - second > unknown.joined,
  };
}

/** How many of a hundred that we could follow stayed. Only 0 when nobody did, and only 100 when everybody did. */
export function stayedPercent({ followed, stillHere }: Pick<JoinCount, "followed" | "stillHere">): number {
  if (followed === 0 || stillHere === 0) return 0;
  if (stillHere >= followed) return 100;
  return Math.min(Math.max(Math.round((stillHere / followed) * 100), 1), 99);
}

/**
 * What we can say about who stayed of a link with a crowd. Without a percentage:
 * "100%" of three people reads as if everybody of a hundred is still here.
 */
export function followedText({ followed, stillHere }: Pick<JoinCount, "followed" | "stillHere">): string {
  if (followed === 0) return "We can't say how many of them are still here.";
  const [of, here] = [followed, stillHere].map((number) => number.toLocaleString("en-US"));
  // Not "follow": to a streamer that is something people do on Twitch.
  return `For ${of} of them we know if they stayed: ${here} ${stillHere === 1 ? "is" : "are"} still here.`;
}

/** The address of a link, as people paste it. */
export const inviteUrl = (code: string): string => `https://discord.gg/${code}`;
/** The same without the part nobody reads. */
export const shortInviteUrl = (code: string): string => `discord.gg/${code}`;

/** What a line is called on the page. */
export const inviteTitle = ({ name, code }: Pick<InviteRow, "name" | "code">): string =>
  name ?? (code === null ? "Voice channel invites" : shortInviteUrl(code));
