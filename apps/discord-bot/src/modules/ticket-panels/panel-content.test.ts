import { describe, expect, test } from "bun:test";
import { defaultTicketPanel } from "@repo/discord-message";
import type { TicketCategory } from "@repo/supabase/queries/tickets/config";
import { categoriesOnPanel, readPanelDesign } from "./panel-content";
import { panelControlIds, parsePanelControlId } from "./panel-ids";

const category = (id: string, patch: Partial<TicketCategory> = {}): TicketCategory => ({
  id,
  guild_id: "server",
  slug: id,
  name: id,
  description: "",
  emoji: null,
  enabled: true,
  archived_at: null,
  position: 0,
  created_at: "2027-01-01T00:00:00Z",
  updated_at: "2027-01-01T00:00:00Z",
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
  ...patch,
});

describe("what a panel offers", () => {
  const categories = [category("question"), category("report"), category("paused", { enabled: false }), category("old", { archived_at: "2027-01-02T00:00:00Z" })];

  test("its own categories, without the ones that were deleted, archived or switched off", () => {
    const panel = { category_ids: ["deleted", "old", "paused", "report"] };
    expect(categoriesOnPanel(panel, categories).map(({ id }) => id)).toEqual(["report"]);
  });

  test("in the order of the server's list", () => {
    expect(categoriesOnPanel({ category_ids: ["report", "question"] }, categories).map(({ id }) => id)).toEqual(["question", "report"]);
  });
});

test("a design that can't be read is no design, and never StreamWizard's own", () => {
  expect(readPanelDesign({ panel: defaultTicketPanel() })?.buttonLabel).toBe("Create Ticket");
  expect(readPanelDesign({ panel: { layout: "circle" } })).toBeNull();
  expect(readPanelDesign({ panel: null })).toBeNull();
});

describe("the ids of a panel's controls", () => {
  const PANEL = "0b6f7b0e-6a2e-4a53-9d0e-2f1f2ad1c001";

  test("name the panel and the category", () => {
    const { button, menu } = panelControlIds(PANEL);
    expect(parsePanelControlId(button())).toEqual({ panelId: PANEL, slug: null });
    expect(parsePanelControlId(button("report_somebody"))).toEqual({ panelId: PANEL, slug: "report_somebody" });
    expect(parsePanelControlId(menu)).toEqual({ panelId: PANEL, slug: null });
  });

  test("fit in what Discord takes, with the longest category", () => {
    expect(panelControlIds(PANEL).button("a".repeat(32)).length).toBeLessThanOrEqual(100);
  });

  test("aren't the ids of a ticket", () => {
    for (const id of ["ticket:create", "ticket:create:bug", "ticket-panel", "ticket-panel:"]) expect(parsePanelControlId(id)).toBeNull();
  });
});
