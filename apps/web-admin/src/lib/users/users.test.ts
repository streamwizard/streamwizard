import { expect, test } from "bun:test";
import { planBadge } from "@/lib/users/users";

test("a plan that ran out says Ended, whatever status it kept", () => {
  expect(planBadge({ status: "active", counts: true })).toEqual({ label: "Active", variant: "default" });
  expect(planBadge({ status: "active", counts: false })).toEqual({ label: "Ended", variant: "outline" });
  expect(planBadge({ status: "past_due", counts: false })).toEqual({ label: "Ended", variant: "outline" });
  expect(planBadge({ status: "canceled", counts: false })).toEqual({ label: "Canceled", variant: "outline" });
});
