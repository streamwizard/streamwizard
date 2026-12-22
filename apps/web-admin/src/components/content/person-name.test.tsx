import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { PersonName } from "./person-name";

const text = (props: Parameters<typeof PersonName>[0]) =>
  renderToStaticMarkup(<PersonName {...props} />)
    .replace(/<[^>]+>/g, "")
    .replace(/&#x27;/g, "'");
const alex = { name: "Alex", avatarUrl: null };

test("a version an AI agent made names the agent and its owner", () => {
  expect(text({ person: alex, agent: "Claude" })).toBe("Claude, Alex's agent");
  expect(text({ person: null, agent: "Claude" })).toBe("Claude, an AI agent");
  expect(text({ person: alex })).toContain("Alex");
  expect(text({ person: null })).toBe("Unknown");
});
