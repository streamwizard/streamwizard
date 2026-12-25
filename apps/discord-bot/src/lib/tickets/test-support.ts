import { mock } from "bun:test";
import {
  ChannelType,
  Collection,
  DiscordAPIError,
  embedLength,
  PermissionFlagsBits,
  type Guild,
  type GuildMember,
  type Message,
  type OverwriteData,
  type TextChannel,
} from "discord.js";
import type { ArchivedMessage } from "@repo/supabase/queries/tickets/archive";
import type { TrackedTicket } from "@/lib/tickets/ticket-activity";

// Only for tests of the ticket flows: an in-memory database behind the real
// query functions, and just enough of a Discord server to run them against.
// Import this before the code under test, and load that with `await import`,
// because the modules replaced below are read when it loads.

type Row = Record<string, unknown>;

const CREATED_AT = "2026-01-01T00:00:00.000Z";

const DEFAULTS: Record<string, Row> = {
  discord_tickets: {
    status: "open",
    product: null,
    priority: null,
    created_at: CREATED_AT,
    opener_user_id: null,
    claimed_by_discord_user_id: null,
    claimed_by_name: null,
    last_message_at: null,
    last_message_by_staff: null,
    first_response_at: null,
    stale_warned_at: null,
    stale_closes_at: null,
    close_requested_at: null,
    close_request_expires_at: null,
    transcript_message_count: null,
    feedback_rating: null,
  },
  discord_ticket_messages: { attachments: [], embeds: [], deleted_at: null },
};

/** Every table, by name. Tests put rows in and read them back. */
export const db: Record<string, Row[]> = {};
/** Set to make a query fail: called with the table or function name and what is done to it. */
export const failure: { of: ((name: string, action: string) => Error | null) | null } = { of: null };
/** What reportError was called with. */
export const reported: { error: unknown; context: string }[] = [];
/** What the open-ticket cache answers for every channel. */
export const tracked: { ticket: TrackedTicket | null } = { ticket: null };
/** Timeline entries, in order. */
export const timeline: { type: string; ticketId: string; actorId: string | null }[] = [];

let nextId = 0;

export function addRow(table: string, row: Row): Row {
  const added = { id: `${table}-${++nextId}`, ...DEFAULTS[table], ...row };
  (db[table] ??= []).push(added);
  return added;
}

export function resetTicketTest(): void {
  for (const table of Object.keys(db)) delete db[table];
  failure.of = null;
  tracked.ticket = null;
  reported.length = 0;
  timeline.length = 0;
}

/** The PostgREST calls the ticket queries make, over `db`. */
class Query implements PromiseLike<{ data: unknown; error: Error | null; count: number }> {
  private readonly filters: ((row: Row) => boolean)[] = [];
  private action: "select" | "insert" | "upsert" | "update" | "delete" = "select";
  private values: Row[] = [];
  private unique: string[] | null = null;
  private single_ = false;

  constructor(private readonly table: string) {}

  select() {
    return this;
  }
  insert(values: Row | Row[]) {
    this.action = "insert";
    this.values = [values].flat();
    return this;
  }
  upsert(values: Row | Row[], { onConflict }: { onConflict: string }) {
    this.action = "upsert";
    this.values = [values].flat();
    this.unique = onConflict.split(",");
    return this;
  }
  update(values: Row) {
    this.action = "update";
    this.values = [values];
    return this;
  }
  delete() {
    this.action = "delete";
    return this;
  }
  eq(column: string, value: unknown) {
    this.filters.push((row) => row[column] === value);
    return this;
  }
  is(column: string, value: unknown) {
    this.filters.push((row) => (row[column] ?? null) === value);
    return this;
  }
  not(column: string, _operator: string, value: unknown) {
    this.filters.push((row) => (row[column] ?? null) !== value);
    return this;
  }
  in(column: string, values: unknown[]) {
    this.filters.push((row) => values.includes(row[column]));
    return this;
  }
  order() {
    return this;
  }
  limit() {
    return this;
  }
  range() {
    return this;
  }
  single() {
    this.single_ = true;
    return this;
  }
  maybeSingle() {
    return this.single();
  }

  private run(): Row[] {
    const matching = (db[this.table] ??= []).filter((row) => this.filters.every((filter) => filter(row)));
    if (this.action === "insert") return this.values.map((row) => addRow(this.table, row));
    if (this.action === "upsert") {
      const fresh = this.values.filter((row) => !db[this.table]!.some((old) => this.unique!.every((key) => old[key] === row[key])));
      return fresh.map((row) => addRow(this.table, row));
    }
    if (this.action === "update") for (const row of matching) Object.assign(row, this.values[0]);
    if (this.action === "delete") db[this.table] = db[this.table]!.filter((row) => !matching.includes(row));
    return matching;
  }

  then<A, B>(
    resolve?: ((value: { data: unknown; error: Error | null; count: number }) => A | PromiseLike<A>) | null,
    reject?: ((reason: unknown) => B | PromiseLike<B>) | null,
  ): Promise<A | B> {
    const error = failure.of?.(this.table, this.action) ?? null;
    if (error) return Promise.resolve({ data: null, error, count: 0 }).then(resolve, reject);
    const rows = this.run().map((row) => ({ ...row }));
    return Promise.resolve({ data: this.single_ ? (rows[0] ?? null) : rows, error: null, count: rows.length }).then(resolve, reject);
  }
}

/** archive_ticket_message, as in the discord_ticket_sweeper migration. */
function archiveMessage(args: { p_ticket_id: string; p_message: ArchivedMessage; p_counts: boolean; p_by_staff: boolean }): void {
  const at = args.p_message.created_at;
  if (!db.discord_ticket_messages?.some((row) => row.message_id === args.p_message.message_id)) {
    addRow("discord_ticket_messages", { ...args.p_message, ticket_id: args.p_ticket_id });
  }
  const ticket = db.discord_tickets?.find((row) => row.id === args.p_ticket_id) as
    | { last_message_at: string | null; last_message_by_staff: boolean | null; first_response_at: string | null; stale_warned_at: string | null }
    | undefined;
  if (!args.p_counts || !ticket) return;
  if (ticket.last_message_at === null || at >= ticket.last_message_at) {
    ticket.last_message_at = at;
    ticket.last_message_by_staff = args.p_by_staff;
  }
  if (args.p_by_staff && (ticket.first_response_at === null || at < ticket.first_response_at)) ticket.first_response_at = at;
  if (ticket.stale_warned_at !== null && at >= ticket.stale_warned_at) ticket.stale_warned_at = null;
}

mock.module("@repo/supabase", () => ({
  supabase: {
    from: (table: string) => new Query(table),
    rpc: async (name: string, args: Parameters<typeof archiveMessage>[0]) => {
      const error = failure.of?.(name, "rpc") ?? null;
      if (error) return { data: null, error };
      if (name === "archive_ticket_message") archiveMessage(args);
      return { data: name === "next_ticket_number" ? 1 : [], error: null };
    },
  },
}));
mock.module("@repo/sentry", () => ({
  reportError: (error: unknown, context: string) => void reported.push({ error, context }),
}));
mock.module("@/lib/env", () => ({ env: { NEXT_PUBLIC_BASE_URL: "https://example.com" } }));
mock.module("@/lib/tickets/events", () => ({
  recordTicketEvent: async (_guild: unknown, ticket: { id: string }, type: string, actor: { id: string } | null) =>
    void timeline.push({ type, ticketId: ticket.id, actorId: actor?.id ?? null }),
  logTicketReply: async () => {},
}));
// Whole again: another test file replaces it with only the part it needs.
mock.module("@/lib/tickets/ticket-activity", () => ({
  getOpenTicket: async () => tracked.ticket,
  isOpenTicketChannel: async () => false,
  trackTicketChannel: () => {},
  forgetOpenTickets: () => {},
}));

/** What discord.js throws when Discord refuses a request. */
export const discordError = (code: number, message = "Refused") =>
  new DiscordAPIError({ code, message }, code, code === 50013 ? 403 : 404, "PATCH", "https://discord.com/api", {});

export const BOT_ID = "bot";
export const STAFF_ROLE = "staff-role";

export interface FakeChannel {
  id: string;
  parentId: string | null;
  deleted: boolean;
  sent: { content?: string; embeds?: unknown[]; components?: unknown[] }[];
  /** Newest last. */
  history: Message[];
  /** What the next call of that name throws, once. */
  failOnce: Partial<Record<"send" | "delete" | "setParent" | "permissions", Error>>;
  channel: TextChannel;
}

export interface FakeGuild {
  guild: Guild;
  channels: Map<string, FakeChannel>;
  addMember(id: string, options?: { roleIds?: string[]; bot?: boolean }): GuildMember;
  /** The member leaves the server. */
  removeMember(id: string): void;
  /** A Discord category for ticket channels, still empty. */
  addCategory(id: string): void;
  addChannel(id: string, options?: { parentId?: string | null; overwrites?: OverwriteData[] }): FakeChannel;
}

export function fakeGuild(id: string): FakeGuild {
  const members = new Collection<string, GuildMember>();
  const channels = new Map<string, FakeChannel>();
  const categories = new Map<string, unknown>();
  const client = { user: { id: BOT_ID, username: "StreamWizard" }, users: { fetch: async () => ({ send: async () => {} }) } };

  const guild = {
    id,
    name: "Server",
    memberCount: 3,
    premiumTier: 0,
    client,
    roles: { everyone: { id }, cache: { has: () => true } },
    members: {
      me: { permissionsIn: () => ({ has: () => true }) },
      fetch: async (memberId: string) => {
        const member = members.get(memberId);
        if (!member) throw discordError(10007, "Unknown Member");
        return member;
      },
    },
    channels: {
      get cache() {
        return new Collection([...channels].map(([channelId, fake]) => [channelId, fake.channel]));
      },
      fetch: async (channelId: string) => {
        if (categories.has(channelId)) return categories.get(channelId);
        const found = channels.get(channelId);
        if (!found || found.deleted) throw discordError(10003, "Unknown Channel");
        return found.channel;
      },
      create: async ({ parent, permissionOverwrites }: { parent: string; permissionOverwrites: OverwriteData[] }) =>
        addChannel(`${id}-channel-${channels.size + 1}`, { parentId: parent, overwrites: permissionOverwrites }).channel,
    },
  } as unknown as Guild;

  function addMember(memberId: string, { roleIds = [], bot = false }: { roleIds?: string[]; bot?: boolean } = {}): GuildMember {
    const member = {
      id: memberId,
      guild,
      displayName: `name-${memberId}`,
      user: { id: memberId, bot, tag: memberId, username: memberId },
      permissions: { has: () => false },
      roles: { cache: new Collection(roleIds.map((roleId) => [roleId, { id: roleId }])) },
      isCommunicationDisabled: () => false,
      toString: () => `<@${memberId}>`,
    } as unknown as GuildMember;
    members.set(memberId, member);
    return member;
  }

  function addChannel(
    channelId: string,
    { parentId = null, overwrites = [] }: { parentId?: string | null; overwrites?: OverwriteData[] } = {},
  ): FakeChannel {
    const permissions = new Collection<string, OverwriteData>();
    const setPermissions = (list: OverwriteData[]) => {
      permissions.clear();
      for (const overwrite of list) permissions.set(String(overwrite.id), overwrite);
    };
    setPermissions(overwrites);
    const failing = (name: keyof FakeChannel["failOnce"]) => {
      const error = fake.failOnce[name];
      delete fake.failOnce[name];
      if (error) throw error;
    };
    const fake: FakeChannel = {
      id: channelId,
      parentId,
      deleted: false,
      sent: [],
      history: [],
      failOnce: {},
      channel: {
        id: channelId,
        type: ChannelType.GuildText,
        guild,
        client,
        get parentId() {
          return fake.parentId;
        },
        permissionsFor: () => ({ has: () => true }),
        permissionOverwrites: {
          cache: permissions,
          set: async (list: OverwriteData[]) => {
            failing("permissions");
            setPermissions(list);
          },
        },
        setParent: async (parent: string) => {
          failing("setParent");
          fake.parentId = parent;
        },
        send: async (message: FakeChannel["sent"][number]) => {
          failing("send");
          const length = (message.embeds ?? []).reduce<number>((sum, embed) => sum + embedLength(JSON.parse(JSON.stringify(embed))), 0);
          if (length > 6000) throw discordError(50035, "Embed size exceeds maximum size of 6000");
          fake.sent.push(message);
        },
        delete: async () => {
          failing("delete");
          if (fake.deleted) throw discordError(10003, "Unknown Channel");
          fake.deleted = true;
        },
        messages: {
          // One page holds everything, and anything before it is empty.
          fetch: async ({ before }: { before?: string } = {}) => {
            if (fake.deleted) throw discordError(10003, "Unknown Channel");
            return new Collection(before ? [] : [...fake.history].reverse().map((message) => [message.id, message]));
          },
        },
      } as unknown as TextChannel,
    };
    channels.set(channelId, fake);
    return fake;
  }

  const addCategory = (categoryId: string) =>
    void categories.set(categoryId, { id: categoryId, type: ChannelType.GuildCategory, children: { cache: new Collection() } });

  addMember(BOT_ID, { bot: true });
  return { guild, channels, addMember, removeMember: (memberId) => void members.delete(memberId), addCategory, addChannel };
}

/** A message as the channel's history returns it. */
export function fakeMessage(id: string, author: GuildMember, at: string, patch: Partial<Record<"webhookId" | "system", unknown>> = {}): Message {
  return {
    id,
    author: { ...author.user, displayAvatarURL: () => "https://example.com/avatar.png" },
    member: author,
    guild: author.guild,
    guildId: author.guild.id,
    webhookId: null,
    system: false,
    content: "Still broken here",
    embeds: [],
    attachments: new Collection(),
    createdAt: new Date(at),
    createdTimestamp: Date.parse(at),
    editedAt: null,
    ...patch,
  } as unknown as Message;
}

/** A guild's ticket settings and one or more categories, as web-admin would have saved them. */
export function addTicketConfig(guildId: string, settings: Row = {}, categories: Row[] = [{ slug: "bug", name: "Bug" }]): void {
  addRow("discord_ticket_settings", {
    guild_id: guildId,
    enabled: true,
    staff_role_id: STAFF_ROLE,
    category_id: "tickets",
    blocked_role_ids: [],
    max_open_per_user: null,
    claim_hides_from_other_staff: false,
    close_mode: "staff_only",
    close_on_member_leave: false,
    dm_on_close: false,
    stale_after_hours: null,
    auto_close_after_hours: null,
    messages: null,
    working_hours: null,
    ...settings,
  });
  for (const category of categories) {
    addRow("discord_ticket_categories", {
      guild_id: guildId,
      description: "",
      emoji: null,
      enabled: true,
      archived_at: null,
      discord_category_id: null,
      opening_message: null,
      staff_role_ids: [],
      ping_role_ids: [],
      required_role_ids: [],
      member_limit: null,
      total_limit: null,
      cooldown_seconds: 0,
      slowmode_seconds: 0,
      claiming_enabled: true,
      feedback_enabled: true,
      channel_name_template: "ticket-[ticket.number]",
      ...category,
    });
  }
}

/** One question on a category's form. */
export function addFormField(guildId: string, id: string, kind: string, patch: Row = {}): void {
  const category = db.discord_ticket_categories?.find((row) => row.guild_id === guildId);
  addRow("discord_ticket_form_fields", {
    id,
    category_id: category?.id,
    "discord_ticket_categories.guild_id": guildId,
    kind,
    label: kind,
    placeholder: "",
    style: "paragraph",
    required: true,
    min_length: null,
    max_length: null,
    options: [],
    ...patch,
  });
}
