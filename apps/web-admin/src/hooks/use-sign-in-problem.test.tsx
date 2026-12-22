import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { act, useEffect } from "react";
import { SIGN_IN_PROBLEMS } from "@/lib/auth/sign-in-problem";
import { installDom } from "@/lib/test-dom";

const dom = await installDom();
const { useSignInProblem } = await import("./use-sign-in-problem");
const { useSignInRetry } = await import("./use-sign-in-retry");
const { SignInBanner } = await import("@/components/shared/sign-in-banner");

let hook: ReturnType<typeof useSignInProblem>;
let retries = 0;

function Page() {
  const signIn = useSignInProblem();
  useEffect(() => {
    hook = signIn;
  });
  useSignInRetry(signIn.refused !== null, () => void retries++);
  if (!signIn.refused) return "fine";
  return <SignInBanner problem={signIn.refused.problem} safe={signIn.refused.kept ? "Kept." : undefined} />;
}

/** What the server answers a save with: a result, or an error the request ends in. */
const save = async (kept: boolean, answer: { error: string | null } | Error) =>
  await act(() =>
    hook.watch(kept, async () => {
      if (answer instanceof Error) throw answer;
      return answer;
    }),
  );
const signedOut = new Error(SIGN_IN_PROBLEMS["signed-out"].message);

beforeEach(async () => {
  await dom.render(<Page />);
  await save(false, { error: null });
  retries = 0;
});
afterAll(() => dom.restore());

describe("useSignInProblem", () => {
  test("a refused save shows the banner, and one that gets through takes it away", async () => {
    expect(await save(true, signedOut)).toBeNull();
    expect(dom.text()).toContain("You're signed out. Kept. Sign in again to keep saving.");
    expect(await save(true, { error: null })).toEqual({ error: null });
    expect(dom.text()).toBe("fine");
  });

  test("doesn't call text safe that this browser couldn't store", async () => {
    await save(false, signedOut);
    expect(dom.text()).not.toContain("Kept.");
  });

  test("knows a refusal that comes back as a result", async () => {
    expect(await save(true, { error: "Verification required" })).toBeNull();
    expect(dom.text()).toContain("authenticator app");
  });

  test("leaves other failures to the editor", async () => {
    expect(await save(true, { error: "Couldn't save." })).toEqual({ error: "Couldn't save." });
    await expect(save(true, new Error("Failed to fetch"))).rejects.toThrow("Failed to fetch");
    expect(dom.text()).toBe("fine");
  });

  test("still says it when the connection drops as well", async () => {
    await save(true, signedOut);
    await save(true, new Error("Failed to fetch")).catch(() => {});
    expect(dom.text()).toContain("You're signed out.");
  });

  test("tries again when the tab gets focus, once, and only while it waits", async () => {
    await act(async () => void window.dispatchEvent(new Event("focus")));
    expect(retries).toBe(0);
    await save(true, signedOut);
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(retries).toBe(1);
  });
});
