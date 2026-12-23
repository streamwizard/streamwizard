import { expect, test } from "bun:test";
import type { AdminLogEntry } from "@repo/supabase/queries/platform/admin-actions";
import { renderToStaticMarkup } from "react-dom/server";
import { AdminLogList } from "./admin-log-list";

const ANN = { id: "aaaaaaaa-0000-4000-8000-000000000001", name: "Ann", deleted: false };
const GONE = { id: "bbbbbbbb-0000-4000-8000-000000000002", name: null, deleted: true };

const row = (fields: Partial<AdminLogEntry>): AdminLogEntry => ({
  id: 1,
  createdAt: "2026-12-23T10:00:00.000Z",
  action: "users.ban",
  result: "done",
  target: null,
  actor: ANN,
  subject: GONE,
  ...fields,
});

test("a row says who did what for whom, and a deleted account is only an id", () => {
  const html = renderToStaticMarkup(<AdminLogList rows={[row({})]} />);
  expect(html).toContain("banned");
  expect(html).toContain(`href="/users/${ANN.id}"`);
  expect(html).toContain("Deleted account bbbbbbbb");
  expect(html).not.toContain(`href="/users/${GONE.id}"`);
});

test("a failed action says so, and an action from another version shows its key", () => {
  const html = renderToStaticMarkup(<AdminLogList rows={[row({ result: "failed", action: "users.something-new", subject: null })]} />);
  expect(html).toContain("Failed");
  expect(html).toContain("users.something-new");
});
