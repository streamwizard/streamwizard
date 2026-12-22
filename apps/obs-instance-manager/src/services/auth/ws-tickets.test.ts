import { expect, test } from "bun:test";
import { consumeTicket, issueTicket } from "./ws-tickets";

// SWIRL-431: the scoped obsctl socket and the raw obsws proxy share one ticket
// store, so a ticket for one must never open the other.

test("an obsws ticket does not open the obsctl socket", () => {
  const ticket = issueTicket({ userId: "u", scope: "obsws", instanceId: "a" });
  expect(consumeTicket(ticket, "obsctl", "a")).toBeNull();
});

test("an obsctl ticket does not open the raw obsws proxy", () => {
  const ticket = issueTicket({ userId: "u", scope: "obsctl", instanceId: "a" });
  expect(consumeTicket(ticket, "obsws", "a")).toBeNull();
});

test("an obsctl ticket for instance A does not open instance B", () => {
  const ticket = issueTicket({ userId: "u", scope: "obsctl", instanceId: "a" });
  expect(consumeTicket(ticket, "obsctl", "b")).toBeNull();
});

test("an obsctl ticket opens its own instance once", () => {
  const ticket = issueTicket({ userId: "u", scope: "obsctl", instanceId: "a" });
  expect(consumeTicket(ticket, "obsctl", "a")).toMatchObject({ userId: "u", scope: "obsctl", instanceId: "a" });
  expect(consumeTicket(ticket, "obsctl", "a")).toBeNull();
});
