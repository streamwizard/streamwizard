import { describe, expect, test } from "bun:test";
import { newAlertSaved, switchedText } from "./alert";

const OFF = "Go-live alerts as a whole are off, so nothing goes out yet. Switch them on at the top of this page.";

describe("what is said after a change", () => {
  test("a new alert only promises a post when alerts are on", () => {
    expect(newAlertSaved("Clyde", true)).toBe("Saved. The bot posts the next time Clyde goes live.");
    expect(newAlertSaved("Clyde", false)).toBe(`Saved. ${OFF}`);
  });

  test("so does switching one on", () => {
    expect(switchedText("Clyde", { enabled: true, alertsOn: true })).toBe("The alert for Clyde is on. It starts with the next stream.");
    expect(switchedText("Clyde", { enabled: true, alertsOn: false })).toBe(`The alert for Clyde is on. ${OFF}`);
    expect(switchedText("Clyde", { enabled: false, alertsOn: false })).toBe("The alert for Clyde is off.");
  });
});
