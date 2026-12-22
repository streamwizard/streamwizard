import { describe, expect, test } from "bun:test";
import { requireLocal } from "./local-only";

describe("requireLocal", () => {
  test.each(["http://127.0.0.1:54321", "http://localhost:54321", "http://[::1]:54321"])("takes %s", (url) => {
    expect(requireLocal("API_URL", url)).toBe(url);
  });

  test.each([
    undefined,
    "",
    "not a url",
    "https://project.supabase.co",
    "http://10.0.0.5:54321",
    "http://0.0.0.0:54321",
    "https://localhost.example.com",
    "https://127.0.0.1.example.com",
    "https://localhost@example.com",
    "https://example.com/?host=localhost",
  ])("refuses %s", (url) => {
    expect(() => requireLocal("API_URL", url)).toThrow("only run against the local Supabase stack");
  });
});
