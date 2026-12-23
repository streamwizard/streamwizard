import { expect, it } from "bun:test";
import { twitchDisconnectEmail } from "./twitch-disconnect-email";

it("names the date and the way to keep the account, once per disconnect", () => {
  const email = twitchDisconnectEmail({
    userId: "user-1",
    to: "streamer@example.com",
    disconnectedAt: "2026-12-01T12:00:00+00:00",
    deletionDueAt: new Date("2026-12-08T12:00:00.000Z"),
    webAppUrl: "https://streamwizard.org",
  });
  expect(email.subject).toBe("Your StreamWizard account will be deleted on 8 December 2026");
  expect(email.text).toContain("isn't connected to your Twitch account any more");
  expect(email.text).toContain("https://streamwizard.org/login");
  expect(email.html).toContain('<a href="https://streamwizard.org/login">');
  expect(email.idempotencyKey).toBe("twitch-disconnect:user-1:2026-12-01T12:00:00+00:00");
});
