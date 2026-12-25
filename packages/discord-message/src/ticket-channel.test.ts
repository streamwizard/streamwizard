import { describe, expect, test } from "bun:test";
import { renderTicketChannelName, ticketChannelNameSchema } from "./ticket-channel";

describe("the name of a ticket's channel", () => {
  const values = { "ticket.number": "0012", "member.name": "Wümpus The 3rd!", "ticket.category": "Bug" };

  test("the default template", () => {
    expect(renderTicketChannelName("ticket-[ticket.number]", values, "ticket-0012")).toBe("ticket-0012");
  });

  test("names are made safe for Discord", () => {
    expect(renderTicketChannelName("[ticket.category]-[member.name]", values, "x")).toBe("bug-wumpus-the-3rd");
  });

  test("a template that renders to nothing falls back", () => {
    expect(renderTicketChannelName("[member.name]", { "member.name": "🎮🎮" }, "ticket-0012")).toBe("ticket-0012");
  });

  test("a long name is cut to what Discord takes", () => {
    expect(renderTicketChannelName("[member.name]", { "member.name": "a".repeat(140) }, "x")).toHaveLength(100);
  });
});

describe("a template is only saved", () => {
  const problem = (template: string) => ticketChannelNameSchema.safeParse(template).error?.issues[0]?.message ?? null;

  test("with characters a channel name can have", () => {
    expect(problem("ticket-[ticket.number]")).toBeNull();
    expect(problem("[ticket.category]_[member.name]")).toBeNull();
    expect(problem("Ticket [ticket.number]")).toContain("lowercase letters");
    expect(problem("  ")).toContain("can't be empty");
    expect(problem("a".repeat(101))).toContain("100 characters");
  });

  test("with placeholders the bot fills in", () => {
    expect(problem("[ticket.product]-1")).toBe("The bot can't fill in [ticket.product] in a channel name.");
  });
});
