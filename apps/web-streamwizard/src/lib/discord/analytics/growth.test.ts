import { expect, test } from "bun:test";
import { joinsPoints } from "./growth";
import { dayPoints } from "./numbers";

test("many days become weeks that count back from the last day", () => {
  const points = dayPoints([], { from: "2027-01-01", to: "2027-03-01" }).map((point) => ({ ...point, joins: 1, leaves: 2 }));
  const weeks = joinsPoints(points);
  expect(weeks.at(-1)).toEqual({ from: "2027-02-23", to: "2027-03-01", joins: 7, leaves: 14 });
  expect(weeks.reduce((total, { joins }) => total + joins, 0)).toBe(points.length);
  expect(joinsPoints(points.slice(0, 30))).toHaveLength(30);
});
