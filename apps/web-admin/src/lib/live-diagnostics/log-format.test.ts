import { describe, expect, test } from "bun:test";
import { formatLogLine, stripAnsi } from "./log-format";

describe("log lines", () => {
  test("ANSI colour codes are stripped", () => {
    expect(stripAnsi("\x1b[2m2026-12-18T12:00:00Z\x1b[0m \x1b[32m INFO\x1b[0m ingest: session up")).toBe("2026-12-18T12:00:00Z  INFO ingest: session up");
  });

  test("a JSON line: level, message, then the rest as key=value", () => {
    const line = JSON.stringify({ time: "2026-12-18T12:00:00.000Z", level: "warn", message: "OBS restart", instanceId: "abc", attempt: 2, meta: { a: 1 } });
    expect(formatLogLine(line)).toBe('WARN OBS restart instanceId=abc attempt=2 meta={"a":1}');
  });

  test("not JSON, or cut JSON, stays as it is", () => {
    expect(formatLogLine("plain line")).toBe("plain line");
    expect(formatLogLine('{"level":"info","message":"cut')).toBe('{"level":"info","message":"cut');
    expect(formatLogLine("[1,2]")).toBe("[1,2]");
  });

  test("ANSI inside a JSON line is stripped first", () => {
    expect(formatLogLine(`\x1b[0m${JSON.stringify({ level: "info", msg: "hi" })}`)).toBe("INFO hi");
  });
});
