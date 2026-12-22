import { describe, expect, test } from "bun:test";
import { foundAccount, isTakenBack, type TypedAccount } from "./typed-account";

/** Types a name letter by letter into a setting, with Twitch answering after each letter. */
function typeName(stored: unknown, name: string, accounts: Record<string, string>): unknown {
  let last: TypedAccount | null = null;
  for (let i = 1; i <= name.length; i++) {
    if (isTakenBack(last, stored, name.slice(0, i - 1), name.slice(0, i))) {
      stored = last.before;
      last = null;
    }
    const id = accounts[name.slice(0, i)];
    if (id && id !== stored) {
      last = foundAccount(last, stored, id);
      stored = id;
    }
  }
  return stored;
}

describe("an account typed by name", () => {
  test("an account passed on the way isn't kept when the full name doesn't exist", () => {
    expect(typeName("111", "friendlyguy", { friend: "555" })).toBe("111");
    expect(typeName(undefined, "friendlyguy", { friend: "555", friendly: "556" })).toBeUndefined();
  });

  test("the account of the full name is stored", () => {
    expect(typeName("111", "friendlyguy", { friend: "555", friendlyguy: "777" })).toBe("777");
    expect(typeName("111", "friend", { friend: "555" })).toBe("555");
  });

  test("a second find in a row goes back to what was there first", () => {
    const first = foundAccount(null, "111", "555");
    expect(foundAccount(first, "555", "556")).toEqual({ id: "556", before: "111" });
  });

  test("a space around the name isn't another name", () => {
    expect(isTakenBack({ id: "555", before: "111" }, "555", "friend", "friend ")).toBe(false);
  });

  test("what an undo put back stays", () => {
    expect(isTakenBack({ id: "555", before: "111" }, "222", "friend", "friendl")).toBe(false);
  });
});
