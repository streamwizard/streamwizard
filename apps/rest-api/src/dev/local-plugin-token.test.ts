import { describe, expect, it } from "bun:test";
import { notLocalReason } from "@/dev/local-plugin-token";

// The script's only guard: it must stop for anything but the local Supabase.

const local = { NODE_ENV: "development", SUPABASE_URL: "http://127.0.0.1:54321", SUPABASE_SECRET_KEY: "local-key" };

describe("local-plugin-token: local Supabase only", () => {
  it("accepts the local Supabase on localhost, 127.0.0.1 and ::1", () => {
    expect(notLocalReason(local)).toBeNull();
    expect(notLocalReason({ ...local, SUPABASE_URL: "http://localhost:54321" })).toBeNull();
    expect(notLocalReason({ ...local, SUPABASE_URL: "http://[::1]:54321" })).toBeNull();
  });

  it("refuses every other address", () => {
    for (const url of [
      undefined,
      "",
      "not a url",
      "https://abcdefghijklmnop.supabase.co",
      "http://abcdefghijklmnop.supabase.co",
      "https://127.0.0.1:54321",
      "http://127.0.0.1.example.test:54321",
      "http://localhost.example.test:54321",
      "http://localhost@example.test:54321",
      "http://user:pass@127.0.0.1:54321",
      "http://10.10.10.73:54321",
      "http://host.docker.internal:54321",
      "http://0.0.0.0:54321",
    ]) {
      expect(notLocalReason({ ...local, SUPABASE_URL: url })).not.toBeNull();
    }
  });

  it("refuses staging and production, an unset NODE_ENV, and a missing service key", () => {
    expect(notLocalReason({ ...local, NODE_ENV: undefined })).not.toBeNull();
    expect(notLocalReason({ ...local, NODE_ENV: "production" })).not.toBeNull();
    expect(notLocalReason({ ...local, NODE_ENV: "staging" })).not.toBeNull();
    expect(notLocalReason({ ...local, SUPABASE_SECRET_KEY: undefined })).not.toBeNull();
  });
});
