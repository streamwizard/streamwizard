import { expect, test } from "bun:test";
import { parseStepperDraft, settleStepperDraft } from "./stepper-draft";

test("only a readable in-range number passes while typing", () => {
  expect(parseStepperDraft("", 1, 60, 1)).toBeNull();
  expect(parseStepperDraft("0", 1, 60, 1)).toBeNull();
  expect(parseStepperDraft("61", 1, 60, 1)).toBeNull();
  expect(parseStepperDraft("3", 1, 60, 1)).toBe(3);
  expect(parseStepperDraft("2.5", 1, 60, 1)).toBeNull();
  expect(parseStepperDraft("abc", 1, 60, 1)).toBeNull();
});

test("decimals only with a fractional step, comma too", () => {
  expect(parseStepperDraft("0.5", 0, 50, 0.5)).toBe(0.5);
  expect(parseStepperDraft("1,5", 0, 50, 0.5)).toBe(1.5);
  expect(parseStepperDraft("1.", 0, 50, 0.5)).toBeNull();
});

test("a blur clamps, or keeps the value when the box is unreadable", () => {
  expect(settleStepperDraft("", 4, 1, 60, 1)).toBe(4);
  expect(settleStepperDraft("0", 4, 1, 60, 1)).toBe(1);
  expect(settleStepperDraft("99", 4, 1, 60, 1)).toBe(60);
  expect(settleStepperDraft("7", 4, 1, 60, 1)).toBe(7);
});
