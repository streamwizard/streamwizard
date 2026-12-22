import { expect, test } from "bun:test";
import { stepNumber, typedNumber } from "./number-step";

test("plus and minus go one at a time, and minus stops at the lowest", () => {
  expect(stepNumber("1", 1, 1)).toBe("2");
  expect(stepNumber("2", -1, 1)).toBe("1");
  expect(stepNumber("1", -1, 1)).toBe("1");
  expect(stepNumber("1.1", 1, 1)).toBe("2.1");
  expect(stepNumber("1.5", -1, 1)).toBe("1");
});

test("a lower number someone typed stays as it is, and plus counts up from it", () => {
  expect(stepNumber("-5", -1, 0)).toBe("-5");
  expect(stepNumber("-5", 1, 0)).toBe("-4");
});

test("an empty box or old text starts at the lowest", () => {
  expect(stepNumber("", 1, 1)).toBe("1");
  expect(stepNumber("hello", 1, 0)).toBe("0");
  expect(typedNumber("hello")).toBeNull();
  expect(typedNumber(" ")).toBeNull();
  expect(typedNumber("0")).toBe(0);
});
