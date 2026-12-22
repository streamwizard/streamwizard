import { describe, expect, test } from "bun:test";
import { SIGN_IN_PROBLEMS, signInProblemOf } from "./sign-in-problem";

describe("signInProblemOf", () => {
  test("knows every answer the proxy gives a refused action", () => {
    for (const [problem, { message }] of Object.entries(SIGN_IN_PROBLEMS)) {
      expect(signInProblemOf(new Error(message))).toBe(problem as keyof typeof SIGN_IN_PROBLEMS);
      expect(signInProblemOf(message)).toBe(problem as keyof typeof SIGN_IN_PROBLEMS);
    }
  });

  test("knows the refusals of assertAdmin", () => {
    expect(signInProblemOf("Not signed in")).toBe("signed-out");
    expect(signInProblemOf("Verification required")).toBe("verify");
    expect(signInProblemOf("Not authorized")).toBe("no-access");
  });

  test("leaves every other failure alone", () => {
    for (const failure of [new TypeError("Failed to fetch"), "Couldn't save.", "", null, undefined, { message: "Not signed in" }, "toString"]) {
      expect(signInProblemOf(failure)).toBeNull();
    }
  });
});
