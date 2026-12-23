import { describe, expect, test } from "bun:test";
import { bestUnit, describeSeconds, inUnit, nearestStop, SLIDER_STOPS, sliderTicks, stopsWithin, toSeconds } from "./duration-scale";

describe("duration scale", () => {
  test("snaps to the closest stop and pins past the end", () => {
    expect(SLIDER_STOPS[nearestStop(1)]).toBe(1);
    expect(SLIDER_STOPS[nearestStop(58)]).toBe(60);
    expect(SLIDER_STOPS[nearestStop(7200)]).toBe(3600);
  });

  test("picks the largest whole unit", () => {
    expect(bestUnit(90)).toBe("s");
    expect(bestUnit(120)).toBe("m");
    expect(bestUnit(7200)).toBe("h");
    expect(bestUnit(5400)).toBe("m");
  });

  test("shows seconds in a unit", () => {
    expect(inUnit(90, "m")).toBe(1.5);
    expect(inUnit(7200, "h")).toBe(2);
  });

  test("reads typed amounts and keeps them in range", () => {
    expect(toSeconds("1.5", "m", 1, 86_400)).toBe(90);
    expect(toSeconds("1,5", "h", 1, 86_400)).toBe(5400);
    expect(toSeconds("30", "h", 1, 86_400)).toBe(86_400);
    expect(toSeconds("0", "s", 1, 86_400)).toBe(1);
    expect(toSeconds("", "s", 1, 86_400)).toBeUndefined();
    expect(toSeconds("abc", "s", 1, 86_400)).toBeUndefined();
  });

  test("describes a time in words", () => {
    expect(describeSeconds(45)).toBe("45 sec");
    expect(describeSeconds(125)).toBe("2 min 5 sec");
    expect(describeSeconds(5400)).toBe("1 hr 30 min");
  });
});

describe("slider range", () => {
  test("a field's range keeps only the stops inside it, with its ends and round times as labels", () => {
    const poll = stopsWithin(15, 1800);
    expect(poll[0]).toBe(15);
    expect(poll.at(-1)).toBe(1800);
    expect(sliderTicks(poll)).toEqual([15, 60, 600, 1800]);
    expect(sliderTicks(stopsWithin(1, 86_400))).toEqual([1, 60, 600, 3600]);
  });
});
