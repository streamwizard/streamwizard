import { describe, expect, test } from "bun:test";
import { adminReturnPath, withReturnPath } from "./return-path";

describe("adminReturnPath", () => {
  test("keeps pages of the admin untouched", () => {
    for (const path of [
      "/",
      "/content/4f9d1c1e-0000-4000-8000-000000000001",
      "/users?filter=paying&q=a%26b",
      "/users?from=https://evil.example",
      "/discord/tickets/12.css",
      "/loginx",
      "/authors",
      "/content?next=/login",
    ]) {
      expect(adminReturnPath(path)).toBe(path);
    }
  });

  test("refuses anything that isn't one path", () => {
    for (const value of [undefined, null, "", 1, ["/users"], {}, "users", " /users", `/${"a".repeat(2000)}`]) {
      expect(adminReturnPath(value)).toBeNull();
    }
  });

  test("refuses every way of naming another site", () => {
    for (const value of [
      "https://evil.example",
      "javascript:alert(1)",
      "//evil.example",
      "///evil.example",
      "/\\evil.example",
      "\\\\evil.example",
      "/\t/evil.example",
      "/\n/evil.example",
      "/\r\n/evil.example",
      "/\u0000/evil.example",
      "/.//evil.example",
      "/..//evil.example",
      "/x/..//evil.example",
      // The same, hidden behind an escape.
      "/%2Fevil.example",
      "/%2f%2fevil.example",
      "/%5Cevil.example",
      "/%5c%5cevil.example",
      "/%09/evil.example",
      "/%0d%0aLocation:%20//evil.example",
      "/%00",
      "/%2e//evil.example",
      "/%",
      "/%ff",
    ]) {
      expect(adminReturnPath(value)).toBeNull();
    }
  });

  test("refuses the sign-in flow itself, which would go in circles", () => {
    for (const value of [
      "/login",
      "/login?next=/users",
      "/login/",
      "/login#x",
      "/auth/verify",
      "/auth/setup",
      "/auth/callback?code=1",
      "/no-access",
      "/api/version",
      "/monitoring",
      "/./login",
      "/users/../login",
      "/%6Cogin",
      "/%61uth/verify",
      "/users/%2e%2e/login",
      "/users%2F..%2Flogin",
    ]) {
      expect(adminReturnPath(value)).toBeNull();
    }
  });
});

describe("withReturnPath", () => {
  test("adds the path as one escaped value", () => {
    expect(withReturnPath("/auth/verify", "/users?q=a&b=c")).toBe("/auth/verify?next=%2Fusers%3Fq%3Da%26b%3Dc");
    expect(withReturnPath("/login?error=signin_required", "/users")).toBe("/login?error=signin_required&next=%2Fusers");
  });

  test("changes nothing without a path, or for someone without access", () => {
    expect(withReturnPath("/login", null)).toBe("/login");
    expect(withReturnPath("/no-access", "/users")).toBe("/no-access");
  });
});
