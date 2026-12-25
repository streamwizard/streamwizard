import { beforeEach, expect, test } from "bun:test";
import { createClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";
import { ensureTicketDefaults } from "./config";
import { ensureServerTicketDefaults } from "./server-defaults";

type Row = Record<string, unknown>;

// The database of one server: what is posted to a table is in it.
let tables: Record<string, Row[]> = {};

const client = createClient<Database>("http://database.test", "key", {
  auth: { persistSession: false, autoRefreshToken: false },
  global: {
    fetch: (async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const table = new URL(String(input)).pathname.split("/").at(-1)!;
      const rows = (tables[table] ??= []);
      if (init.method === "POST") {
        const posted: Row[] = [JSON.parse(String(init.body))].flat();
        rows.push(...posted.filter((row) => !row.slug || !rows.some(({ slug }) => slug === row.slug)).map((row) => ({ id: `${table}-${String(row.slug)}`, ...row })));
        return new Response(null, { status: 201 });
      }
      return Response.json(rows);
    }) as typeof fetch,
  },
});

const column = (table: string, name: string) => (tables[table] ?? []).map((row) => row[name]);

beforeEach(() => {
  tables = {};
});

test("a streamer's server starts with categories that fit any server, and no products", async () => {
  expect(await ensureServerTicketDefaults(client, "server")).toBe(true);
  expect(column("discord_ticket_categories", "name")).toEqual(["Question", "Report somebody", "Other"]);
  expect(new Set(column("discord_ticket_form_fields", "kind"))).toEqual(new Set(["subject", "description"]));
  expect(column("discord_ticket_form_fields", "category_id")).toHaveLength(6);
  expect(column("discord_ticket_products", "slug")).toEqual([]);
  expect(JSON.stringify(tables)).not.toMatch(/streamwizard|obs|overlay/i);
});

test("what a streamer removed doesn't come back", async () => {
  await ensureServerTicketDefaults(client, "server");
  tables.discord_ticket_categories = [];
  expect(await ensureServerTicketDefaults(client, "server")).toBe(false);
  expect(column("discord_ticket_categories", "name")).toEqual([]);
});

test("StreamWizard's own server starts with its products, and a question about them", async () => {
  await ensureTicketDefaults(client, "own");
  expect(column("discord_ticket_categories", "slug")).toEqual(["bug", "feature", "support", "other"]);
  expect(column("discord_ticket_products", "slug")).toHaveLength(8);
  expect(column("discord_ticket_form_fields", "kind")).toContain("product");
});
