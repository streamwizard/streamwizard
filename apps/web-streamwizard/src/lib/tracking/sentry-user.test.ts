import { beforeEach, expect, test } from "bun:test";

const USER = "3f1c2b9e-5a77-4d0e-9a51-0c6b8d2f4e11";

let users: unknown[];
const sdk = { setUser: (user: unknown) => void users.push(user) };
let tracking: typeof import("./sentry-user");
let load = 0;
beforeEach(async () => {
  users = [];
  // A fresh page load each time: the module remembers the user and Sentry.
  tracking = await import(`./sentry-user?load=${load++}`);
});

test("a user who is known before Sentry starts is set when it does", () => {
  tracking.setSentryUser(USER);
  expect(users).toEqual([]);
  tracking.startSentryUser(sdk);
  expect(users).toEqual([{ id: USER }]);
});

test("a user who signs in later is set right away", () => {
  tracking.startSentryUser(sdk);
  tracking.setSentryUser(USER);
  expect(users).toEqual([null, { id: USER }]);
});

test("after logging out there is no user, also when Sentry starts later", () => {
  tracking.setSentryUser(USER);
  tracking.setSentryUser(null);
  tracking.startSentryUser(sdk);
  expect(users).toEqual([null]);
});
