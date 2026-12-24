import { afterAll, beforeEach, expect, mock, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

// The wizard is a dialog, which static markup leaves out, so its first read of
// the session shows that it opened. Spread the real exports: bun shares module
// mocks across test files.
let pathname = "/dashboard";
let opened = false;
const real = {
  navigation: { ...(await import("next/navigation")) },
  session: { ...(await import("@/providers/session-provider")) },
};
mock.module("next/navigation", () => ({
  ...real.navigation,
  usePathname: () => pathname,
  useRouter: () => ({}),
  useSearchParams: () => new URLSearchParams(),
}));
mock.module("@/providers/session-provider", () => ({
  ...real.session,
  useSession: () => {
    opened = true;
    return { id: "user-1" };
  },
}));
afterAll(() => {
  mock.module("next/navigation", () => real.navigation);
  mock.module("@/providers/session-provider", () => real.session);
});

const { OnboardingModal } = await import("./onboarding-modal");

const opensOn = (path: string, initialOnboardingCompleted = false) => {
  pathname = path;
  renderToStaticMarkup(
    <OnboardingModal clipCount={0} discordStatus="not_linked" initialOnboardingCompleted={initialOnboardingCompleted} />,
  );
  return opened;
};

beforeEach(() => {
  opened = false;
});

test("the setup wizard opens for someone who hasn't finished it", () => {
  expect(opensOn("/dashboard")).toBe(true);
});

test("not after it's finished", () => {
  expect(opensOn("/dashboard", true)).toBe(false);
});

test("not over the account page, where a stopped deletion is finished", () => {
  expect(opensOn("/dashboard/settings/account")).toBe(false);
});
