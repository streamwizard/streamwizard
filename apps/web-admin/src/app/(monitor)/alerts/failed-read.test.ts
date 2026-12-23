import { afterAll, describe, expect, mock, spyOn, test } from "bun:test";
import type { AlertNotificationConfig } from "@repo/supabase/queries/alerts/notification-config";
import type { AlertRuleConfig } from "@repo/supabase/queries/alerts/rule-config";

// A form that opens on the code defaults looks like the saved settings, and a
// save writes every field. So a read that fails has to reach the error screen.

const down = new Error("Failed to load alert settings");
let notifications: () => Promise<AlertNotificationConfig[]>;
let rules: () => Promise<AlertRuleConfig[]>;
spyOn(await import("@repo/supabase/queries/alerts/notification-config"), "getAlertNotificationConfigs").mockImplementation(() => notifications());
spyOn(await import("@repo/supabase/queries/alerts/rule-config"), "getAlertRuleConfigs").mockImplementation(() => rules());
const { default: NotificationsPage } = await import("./notifications/page");
const { default: RulesPage } = await import("./rules/page");

afterAll(() => mock.restore());

describe("saved alert settings that can't be read", () => {
  test("notifications: the page fails instead of showing defaults", async () => {
    notifications = () => Promise.reject(down);
    await expect(NotificationsPage()).rejects.toThrow(down);
  });

  test("rules: the page fails instead of showing defaults", async () => {
    rules = () => Promise.reject(down);
    await expect(RulesPage()).rejects.toThrow(down);
  });
});

test("nothing saved yet still opens both forms", async () => {
  notifications = async () => [];
  rules = async () => [];
  expect(await NotificationsPage()).toBeTruthy();
  expect(await RulesPage()).toBeTruthy();
});
