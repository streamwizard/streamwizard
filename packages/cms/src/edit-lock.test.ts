import { expect, test } from "bun:test";
import { editLock } from "./edit-lock";

const trash = { reason: "trash", action: "restore", readOnly: true } as const;
const newer = { reason: "newer", action: "reload", readOnly: true } as const;
const conflict = { reason: "conflict", action: "choose", readOnly: false } as const;

test.each([
  [{ inTrash: false, newer: false, conflict: false }, null],
  [{ inTrash: false, newer: false, conflict: true }, conflict],
  [{ inTrash: false, newer: true, conflict: false }, newer],
  [{ inTrash: false, newer: true, conflict: true }, newer],
  [{ inTrash: true, newer: false, conflict: false }, trash],
  [{ inTrash: true, newer: false, conflict: true }, trash],
  [{ inTrash: true, newer: true, conflict: false }, trash],
  [{ inTrash: true, newer: true, conflict: true }, trash],
])("%j gives one reason, the most important one", (standing, expected) => {
  expect(editLock(standing)).toEqual(expected);
});
