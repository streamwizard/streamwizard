import { afterAll, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { AdminUserDetail } from "@repo/supabase/queries/users/admin-users";

// Streamers have their own tickets in the same table. Staff see those of our
// own server only, also when somebody opened tickets in both.

const OWN_GUILD = "100000000000000001";
const ROWS = [
  { id: "own", guild_id: OWN_GUILD, subject: "Overlay is black" },
  { id: "other", guild_id: "200000000000000002", subject: "Private to the streamer" },
];

let configured: boolean;
/** The tickets the list was drawn with. */
let drawn: string[];

const realAdmin = await import("@repo/supabase/next/admin");
mock.module("@repo/supabase/next/admin", () => ({ ...realAdmin, supabaseAdmin: { from: () => tickets(ROWS) } }));
/** The calls the page makes on its query, applied to `rows`. */
function tickets(rows: typeof ROWS) {
  const answer = {
    select: () => answer,
    order: async () => ({ data: rows, error: null }),
    eq: (column: "guild_id", value: string) => tickets(rows.filter((row) => row[column] === value)),
    in: (column: "id", values: string[]) => tickets(rows.filter((row) => values.includes(row[column]))),
  };
  return answer;
}
spyOn(await import("@repo/supabase/queries/users/admin-users"), "listUserTickets").mockImplementation(async () =>
  ROWS.map(({ id }) => ({ id }) as Awaited<ReturnType<typeof import("@repo/supabase/queries/users/admin-users").listUserTickets>>[number]),
);
const config = await import("@repo/supabase/queries/tickets/config");
spyOn(config, "listTicketCategories").mockImplementation(async () => []);
spyOn(config, "listTicketProducts").mockImplementation(async () => []);
spyOn(await import("@/lib/users/users"), "loadAdminUser").mockImplementation(async () => ({ id: "u1", discord: null }) as AdminUserDetail);
spyOn(await import("@/lib/discord/users"), "resolveDiscordProfiles").mockImplementation(async () => new Map());
const { DiscordApi } = await import("@repo/discord-api");
spyOn(await import("@/lib/discord/api"), "getDiscordContext").mockImplementation(() =>
  configured ? { api: new DiscordApi({ botToken: "test", guildId: OWN_GUILD }), guildId: OWN_GUILD } : null,
);
spyOn(await import("@/components/discord/tickets/ticket-list"), "TicketList").mockImplementation(({ tickets }) => {
  drawn = tickets.map(({ subject }) => subject ?? "");
  return <p>the list</p>;
});

const { default: UserTicketsPage } = await import("./page");
const html = async () => renderToStaticMarkup(await UserTicketsPage({ params: Promise.resolve({ id: "u1" }) }));

beforeEach(() => {
  configured = true;
  drawn = [];
});
afterAll(() => mock.restore());

test("shows the tickets of our own server only", async () => {
  expect(await html()).toContain("the list");
  expect(drawn).toEqual(["Overlay is black"]);
});

test("without our server's id it says so, never that there are no tickets", async () => {
  configured = false;
  const page = await html();
  expect(page).toContain("set up here");
  expect(page).not.toContain("No tickets");
  expect(drawn).toEqual([]);
});
