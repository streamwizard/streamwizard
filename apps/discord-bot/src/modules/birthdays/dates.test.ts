import { expect, test } from "bun:test";
import { dateInWords, dayInZone, readDay, yearsToday } from "./dates";

test("reads a day the way people type it, and only one the month has", () => {
  expect(["3", " 03 ", "3rd", "3."].map((typed) => readDay(typed, 5))).toEqual([3, 3, 3, 3]);
  expect(["", "0", "32", "3 May", "-3", "3.5", "1e1"].map((typed) => readDay(typed, 5))).toEqual(Array(7).fill(null));
  expect(readDay("31", 4)).toBeNull();
  expect(readDay("30", 2)).toBeNull();
  // Without a year we can't say no to it.
  expect(readDay("29", 2)).toBe(29);
  expect(dateInWords({ month: 2, day: 29 })).toBe("29 February");
});

test("the day is the one on the clock there, also around the change to summer time", () => {
  const at = new Date("2027-03-28T00:30:00Z");
  expect(dayInZone("Europe/Amsterdam")(at)).toBe("2027-03-28");
  expect(dayInZone("America/Los_Angeles")(at)).toBe("2027-03-27");
  expect(dayInZone("Pacific/Kiritimati")(new Date("2027-12-31T10:00:00Z"))).toBe("2028-01-01");
});

test("whole years, on the day itself, and 29 February on the 28th", () => {
  expect(yearsToday("2024-05-03", "2027-05-03")).toBe(3);
  expect(yearsToday("2024-05-03", "2027-05-04")).toBeNull();
  // They joined today.
  expect(yearsToday("2027-05-03", "2027-05-03")).toBeNull();
  expect(yearsToday("2024-02-29", "2027-02-28")).toBe(3);
  expect(yearsToday("2024-02-29", "2028-02-28")).toBeNull();
  expect(yearsToday("2024-02-29", "2028-02-29")).toBe(4);
});
