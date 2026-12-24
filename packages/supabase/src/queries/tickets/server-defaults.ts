import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "../../types/supabase";
import { seedTicketDefaults, type TicketDefaults, type TicketStartingField } from "./config";

// What tickets in a streamer's server start with. It is their server, so
// nothing in here is about StreamWizard: config.ts has what StreamWizard's own
// server starts with. All of it can be changed on the dashboard.

export const SERVER_TICKET_CATEGORIES: TicketDefaults["categories"] = [
  { slug: "question", name: "Question", description: "Ask the team something", emoji: "❓" },
  { slug: "report_somebody", name: "Report somebody", description: "Tell us about somebody who breaks the rules", emoji: "🚩" },
  { slug: "other", name: "Other", description: "Anything else", emoji: "📨" },
];

/** The questions a new category starts with. */
export const SERVER_TICKET_FORM: readonly TicketStartingField[] = [
  { kind: "subject", label: "Subject", placeholder: "What it's about, in a few words", style: "short", max_length: 100 },
  {
    kind: "description",
    label: "Description",
    placeholder: "Tell us what's going on, with as much detail as you can",
    style: "paragraph",
    max_length: 2000,
  },
];

/** The design of a new row in discord_ticket_panels: a TicketPanel of @repo/discord-message. */
export const SERVER_TICKET_PANEL = {
  message: {
    version: 1,
    themeId: "classic",
    elements: [
      {
        id: "intro",
        type: "embed",
        title: "Need help?",
        description: "Open a ticket and you get a private channel with the team. Nobody else can read it.",
        // Discord's own blurple: the message is the server's, not StreamWizard's.
        color: 0x5865f2,
        fields: [],
        footer: "",
      },
    ],
  },
  layout: "buttons",
  buttonLabel: "Open a ticket",
  buttonEmoji: "🎫",
  buttonStyle: "primary",
  menuPlaceholder: "What is it about?",
} satisfies Json;

/**
 * Gives a streamer's server its starting categories, once, and leaves the ones
 * that are there alone. Call it with the first save of the ticket settings,
 * never from a page load. Returns whether anything was added.
 */
export const ensureServerTicketDefaults = (client: SupabaseClient<Database>, guildId: string): Promise<boolean> =>
  seedTicketDefaults(client, guildId, { categories: SERVER_TICKET_CATEGORIES, products: [], form: SERVER_TICKET_FORM });
