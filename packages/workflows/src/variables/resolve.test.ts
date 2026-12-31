import { describe, expect, test } from "bun:test";
import { globalScope, resolveTemplate, templatePaths, templateSegments, UnknownVariableError, unreadValue } from "./resolve";

const scope = {
  event: { from: { name: "RaiderOne", id: "42" }, viewers: 12, gifter: null, text: "line1\nline2" },
  steps: { send: { messageId: "abc" } },
};

describe("resolveTemplate", () => {
  test("replaces event and step values", () => {
    expect(resolveTemplate("Thanks {{ event.from.name }} for {{event.viewers}}!", scope)).toBe("Thanks RaiderOne for 12!");
    expect(resolveTemplate("id {{ steps.send.messageId }}", scope)).toBe("id abc");
  });

  test("an empty value uses the fallback, or disappears cleanly", () => {
    expect(resolveTemplate('Thanks {{ event.gifter | "someone" }}!', scope)).toBe("Thanks someone!");
    expect(resolveTemplate("Thanks {{ event.gifter }} !", scope)).toBe("Thanks!");
    expect(resolveTemplate("Thanks {{ event.gifter }} for the gift", scope)).toBe("Thanks for the gift");
    // What the streamer typed keeps its spaces, also around an empty value.
    expect(resolveTemplate("Type !join or ?help , bienvenue !", scope)).toBe("Type !join or ?help , bienvenue !");
    expect(resolveTemplate("Hey {{ event.gifter }} !join now", scope)).toBe("Hey !join now");
    expect(resolveTemplate("a {{ event.gifter }} b", scope)).toBe("a b");
  });

  test("empty values and spaces in a row leave one space, and none before punctuation", () => {
    const empty = "{{ event.gifter }}";
    expect(resolveTemplate(`a ${empty}  ${empty} b`, scope)).toBe("a b");
    expect(resolveTemplate(`a${empty}${empty}b`, scope)).toBe("ab");
    expect(resolveTemplate(`a ${empty} ${empty}\t?!`, scope)).toBe("a?!");
    expect(resolveTemplate(`a ${empty} !${empty} .`, scope)).toBe("a !.");
    expect(resolveTemplate("a  \t b   !", scope)).toBe("a b !");
  });

  test("cleans up a long text in one pass", () => {
    const missing = "{{ state.missing }}";
    const texts = [`a${" ".repeat(150_000)}b`, `a${" \t".repeat(75_000)}b`, `a${missing.repeat(8_000)}${"!".repeat(100_000)}b`];
    for (const text of texts) {
      const start = performance.now();
      resolveTemplate(text, scope);
      expect(performance.now() - start).toBeLessThan(500);
    }
  });

  test("an anonymous person's values are empty, so the fallback applies", () => {
    expect(resolveTemplate('Thanks {{ event.gifter.name | "someone" }}!', scope)).toBe("Thanks someone!");
    expect(resolveTemplate("id {{ event.gifter.id }}", scope)).toBe("id");
    expect(() => resolveTemplate("{{ event.from.nope }}", scope)).toThrow(UnknownVariableError);
  });

  test("an unknown variable throws", () => {
    expect(() => resolveTemplate("{{ event.nope }}", scope)).toThrow(UnknownVariableError);
    expect(() => resolveTemplate("{{ steps.other.x }}", scope)).toThrow(UnknownVariableError);
    expect(() => resolveTemplate("{{ global.nope }}", scope)).toThrow(UnknownVariableError);
    expect(() => resolveTemplate("{{ event.from }}", scope)).toThrow(UnknownVariableError);
    expect(() => resolveTemplate("{{ event.constructor }}", scope)).toThrow(UnknownVariableError);
  });

  test("values are plain text with a length cap", () => {
    expect(resolveTemplate("{{ event.text }}", scope)).toBe("line1 line2");
    const long = { event: { name: "x".repeat(300) } };
    expect(resolveTemplate("{{ event.name }}", long)).toHaveLength(200);
    // A quote an earlier step looked up stays whole.
    expect(resolveTemplate("{{ steps.first.text }}", { event: {}, steps: { first: { text: "x".repeat(450) } } })).toHaveLength(400);
    expect(resolveTemplate("{{ event.name }}{{ event.name }}{{ event.name }}", long, { maxLength: 500 })).toHaveLength(500);
  });

  test("a cut never leaves half an emoji, in one value or in the whole text", () => {
    const party = { event: { name: `${"x".repeat(199)}\u{1F389}` } };
    expect(resolveTemplate("{{ event.name }}", party)).toBe("x".repeat(199));
    // A poll question of 59 letters and an emoji, with Twitch's 60 characters.
    expect(resolveTemplate(`${"x".repeat(59)}\u{1F389}`, party, { maxLength: 60 })).toBe("x".repeat(59));
  });

  test("global values", () => {
    const now = () => new Date("2026-12-17T20:05:00Z");
    const opts = { now, random: () => 0.5, timeZone: "Europe/Amsterdam" };
    expect(resolveTemplate("{{ global.random_number }}", scope, opts)).toBe("51");
    expect(resolveTemplate("{{ global.date }} {{ global.time }} {{ global.weekday }}", scope, opts)).toBe("2026-12-17 21:05 Thursday");
  });

  test("templatePaths lists the variables", () => {
    expect(templatePaths('Hi {{ event.from.name | "you" }} {{global.date}}')).toEqual(["event.from.name", "global.date"]);
  });

  test("templateSegments splits a text into what is typed and its values", () => {
    expect(templateSegments('Hi {{ event.from.name | "you" }}!')).toEqual([
      { type: "text", text: "Hi " },
      { type: "value", raw: '{{ event.from.name | "you" }}', path: "event.from.name", fallback: "you" },
      { type: "text", text: "!" },
    ]);
  });

  test("unreadValue finds a value that would be posted as it's typed", () => {
    const long = `{{ event.from.name | "${"x".repeat(101)}" }}`;
    for (const token of ["{{ event.from.name | someone }}", "{{ event.from.name | }}", "{{ event.from.name }", long]) {
      expect(resolveTemplate(`Hi ${token}!`, scope)).toBe(`Hi ${token}!`);
      expect(unreadValue(`Hi {{ event.viewers }} ${token}!`)).toStartWith("{{ event.from.name");
    }
    for (const text of ["Hi", '{{ event.from.name | "someone" }}', "{{{(>_<)}}}", "{{ hugs }"]) expect(unreadValue(text)).toBeNull();
  });
});

test("the built-in values form a scope for conditions, with the random number as a number", () => {
  const { global } = globalScope({ random: () => 0.369, now: () => new Date("2026-12-17T20:05:00Z") });
  expect(global).toEqual({ random_number: 37, date: "2026-12-17", time: "20:05", weekday: "Thursday" });
});

describe("channel and viewer values", () => {
  const withValues = { ...scope, state: { deaths: 7, game: { name: "Celeste" } }, viewer: { points: 120 } };

  test("read from the loaded values", () => {
    expect(resolveTemplate("Deaths: {{ state.deaths }}, points: {{ viewer.points }}", withValues)).toBe("Deaths: 7, points: 120");
  });

  test("a value that isn't there is empty, so the fallback applies", () => {
    expect(resolveTemplate('{{ state.goal | "no goal" }}', withValues)).toBe("no goal");
    expect(resolveTemplate('{{ viewer.points | "0" }}', scope)).toBe("0");
  });

  test("a widget's object shows as text instead of failing the step", () => {
    expect(resolveTemplate("{{ state.game }}", withValues)).toBe('{"name":"Celeste"}');
  });

  test("bad keys throw", () => {
    expect(() => resolveTemplate("{{ state.Deaths }}", withValues)).toThrow(UnknownVariableError);
    expect(() => resolveTemplate("{{ state.game.name }}", withValues)).toThrow(UnknownVariableError);
  });
});
