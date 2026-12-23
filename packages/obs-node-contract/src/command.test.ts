import { describe, expect, test } from "bun:test";
import { COMMAND_CASES, REFUSED_BODIES } from "./cases/command";
import { MAX_COMMANDS, OBS_REQUESTS, obsCommandAnswerSchema, obsCommandBodySchema } from "./command";

test("every case passes both schemas unchanged", () => {
  for (const { body, results } of COMMAND_CASES) {
    expect(obsCommandBodySchema.parse(body)).toEqual(body);
    expect(obsCommandAnswerSchema.parse({ results })).toEqual({ results });
  }
});

test("a full batch of every request passes", () => {
  const commands = Array.from({ length: MAX_COMMANDS }, (_, i) => ({ request: OBS_REQUESTS[i % OBS_REQUESTS.length]! }));
  expect(obsCommandBodySchema.parse({ commands })).toEqual({ commands });
});

describe("refused", () => {
  test.each(Object.entries(REFUSED_BODIES))("%s", (_name, body) => {
    expect(obsCommandBodySchema.safeParse(body).success).toBe(false);
  });
});

test("a field from a newer or older side is dropped, not refused", () => {
  expect(obsCommandBodySchema.parse({ commands: [{ request: "GetSceneList", later: 1 }], later: 2 })).toEqual({
    commands: [{ request: "GetSceneList" }],
  });
  expect(obsCommandAnswerSchema.parse({ results: [{ ok: true, later: 1 }], later: 2 })).toEqual({ results: [{ ok: true }] });
});
