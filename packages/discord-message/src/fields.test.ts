import { describe, expect, test } from "bun:test";
import {
  addFieldRow, apiFields, dropField, fieldCount, fieldRows, filledFields, moveFieldRow, moveInFieldRow, removeField, removeFieldRow, resizeFieldRow, rowColumns,
} from "./fields";
import { ZERO_WIDTH_SPACE } from "./text";

type Field = { id: string; name: string; value: string; inline: boolean; newRow?: boolean };
const text = (id: string, words = id): Field => ({ id, name: "", value: words, inline: false });
/** "a b | c": the rows, as people see them. */
const make = (rows: string, words?: string): Field[] => rows.split(" | ").reduce<Field[]>((fields, row) => addFieldRow(fields, row.split(" ").map((id) => text(id, words))), []);
const shape = (fields: readonly Field[] | null) => fields && fieldRows(fields).map((row) => row.map((field) => field.id).join(" ")).join(" | ");

describe("fieldRows", () => {
  const old = (inline: string) => fieldRows([...inline].map((c) => ({ inline: c === "i" }))).map((row) => row.length);

  test("reads messages from before rows could be picked as Discord shows them", () => {
    expect(old("iiii")).toEqual([3, 1]);
    expect(old("i.ii")).toEqual([1, 1, 2]);
  });

  test("two short rows stay two rows", () => {
    expect(shape(make("a b | c d"))).toBe("a b | c d");
    expect(shape(make("a b | c | d e f | g h"))).toBe("a b | c | d e f | g h");
  });

  test("only says that a row is new where Discord wouldn't start one", () => {
    expect(make("a b | c d").map((field) => field.newRow)).toEqual([undefined, undefined, true, undefined]);
    expect(make("a b c | d e").some((field) => field.newRow)).toBe(false);
    expect(make("a b | c | d e").some((field) => field.newRow)).toBe(false);
  });
});

describe("resizeFieldRow", () => {
  const resize = (fields: Field[], id: string, size: 1 | 2 | 3) => {
    let n = 0;
    return shape(resizeFieldRow(fields, id, size, () => text(`new${++n}`, "")));
  };

  test("makes room for more", () => {
    expect(resize(make("a | b"), "a", 3)).toBe("a new1 new2 | b");
  });

  test("keeps what has words, in a row under it", () => {
    expect(resize(make("a b c | d"), "b", 1)).toBe("a | b c | d");
    expect(resize(make("a b c"), "a", 2)).toBe("a b | c");
  });

  test("drops the empty ones first", () => {
    const [a, b, c] = make("a b c");
    expect(resize([a!, { ...b!, value: " " }, c!], "a", 2)).toBe("a c");
    expect(resize(make("a b", ""), "a", 1)).toBe("a");
  });
});

test("rows move as a whole, texts within their row", () => {
  const fields = make("a b | c | d e");
  expect(shape(moveFieldRow(fields, "e", -1))).toBe("a b | d e | c");
  expect(shape(moveFieldRow(fields, "a", 1))).toBe("c | a b | d e");
  expect([moveFieldRow(fields, "a", -1), moveFieldRow(fields, "e", 1)]).toEqual([null, null]);
  expect(shape(moveInFieldRow(fields, "e", -1))).toBe("a b | c | e d");
  expect([moveInFieldRow(fields, "a", -1), moveInFieldRow(fields, "b", 1), moveInFieldRow(fields, "c", 1)]).toEqual([null, null, null]);
});

test("removing one leaves the other rows alone", () => {
  expect(shape(removeField(make("a b | c d"), "b"))).toBe("a | c d");
  expect(shape(removeField(make("a | b"), "a"))).toBe("b");
  expect(shape(removeFieldRow(make("a b | c d | e"), "d"))).toBe("a b | e");
});

describe("dropField", () => {
  const drop = (rows: string, ...to: [string, string, "left" | "right" | "above" | "below"]) => shape(dropField(make(rows), ...to));

  test("beside another one, in its row", () => {
    expect(drop("a | b | c", "b", "a", "right")).toBe("a b | c");
    expect(drop("a | b | c", "c", "a", "left")).toBe("c a | b");
    expect(drop("a b c", "c", "a", "left")).toBe("c a b");
    expect(drop("a b | c d", "d", "c", "left")).toBe("a b | d c");
  });

  test("above or below the whole row", () => {
    expect(drop("a b c", "a", "b", "below")).toBe("b c | a");
    expect(drop("a b | c", "c", "b", "above")).toBe("c | a b");
  });

  test("not in a full row, on itself or on nothing", () => {
    expect(drop("a b c | d", "d", "a", "left")).toBe("a b c | d");
    expect(drop("a | b", "a", "a", "right")).toBe("a | b");
    expect(drop("a | b", "a", "zzz", "above")).toBe("a | b");
    expect(drop("a | b", "zzz", "a", "above")).toBe("a | b");
  });
});

describe("apiFields", () => {
  const empty = ZERO_WIDTH_SPACE;

  test("fills up a short row, so Discord starts the next one on a new line", () => {
    expect(apiFields(make("a b | c d")).map(({ value, inline }) => [value, inline])).toEqual([["a", true], ["b", true], [empty, true], ["c", true], ["d", true], [empty, true]]);
    expect(rowColumns(fieldRows(make("a b | c d")))).toEqual([3, 3]);
    expect(rowColumns(fieldRows(make("a b | c | d e")))).toEqual([2, 1, 2]);
    expect(fieldCount(make("a b | c d"))).toBe(6);
  });

  test("leaves out empty boxes, and what is left closes up", () => {
    const [a, b, c, d] = make("a b | c d");
    const fields = [a!, { ...b!, value: " " }, c!, d!];
    expect(shape(filledFields(fields))).toBe("a | c d");
    expect(apiFields(fields).map(({ value, inline }) => [value, inline])).toEqual([["a", false], ["c", true], ["d", true]]);
    expect(apiFields(make("a b", ""))).toEqual([]);
  });

  test("a heading and a text can both be left out", () => {
    expect(apiFields([{ ...text("a"), name: "Hi" }, { ...text("b"), name: "", value: "b" }, { ...text("c", ""), name: "c" }])).toEqual([
      { name: "Hi", value: "a", inline: false },
      { name: empty, value: "b", inline: false },
      { name: "c", value: empty, inline: false },
    ]);
  });
});
