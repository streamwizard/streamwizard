import { describe, expect, it } from "bun:test";
import type { UserIdentity } from "@repo/supabase/queries/users/identity";
import { toCmsPerson } from "@/lib/cms/people";

const user: UserIdentity = { userId: "u1", name: "Sam", email: "sam@example.com", avatarUrl: null, twitch: null, discord: null };

describe("toCmsPerson", () => {
  it("prefers the Twitch name and picture", () => {
    const twitch = { userId: "1", username: "samstreams", profileImageUrl: "https://cdn.example/sam.png", broadcasterType: null };
    expect(toCmsPerson({ ...user, twitch })).toEqual({ name: "samstreams", avatarUrl: "https://cdn.example/sam.png" });
    expect(toCmsPerson(user)).toEqual({ name: "Sam", avatarUrl: null });
  });

  it("never shows an email address", () => {
    expect(toCmsPerson({ ...user, name: "sam@example.com" }).name).toBe("An admin");
    expect(toCmsPerson(undefined).name).toBe("An admin");
  });
});
