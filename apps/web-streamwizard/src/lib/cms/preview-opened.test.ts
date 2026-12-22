import { afterAll, beforeEach, describe, expect, it, spyOn } from "bun:test";
import * as sentry from "@repo/sentry";
import * as previewQueries from "@repo/supabase/queries/cms/preview";
import { notePreviewOpened, type OpenedLink } from "./preview-opened";

const NOW = new Date("2026-12-22T12:00:00Z");
const FIREFOX = "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0";
const shared: OpenedLink = { id: "11111111-0000-4000-8000-000000000001", purpose: "share", lastOpenedAt: null };

let answer: () => Promise<unknown>;
const mark = spyOn(previewQueries, "markCmsPreviewOpened").mockImplementation((async () => answer()) as never);
const report = spyOn(sentry, "reportError").mockImplementation(() => {});

beforeEach(() => {
  answer = async () => ({ error: null });
  mark.mockClear();
  report.mockClear();
});
afterAll(() => {
  mark.mockRestore();
  report.mockRestore();
});

describe("notePreviewOpened", () => {
  it("keeps the time a shared link was opened", async () => {
    await notePreviewOpened(shared, FIREFOX, NOW);
    expect(mark).toHaveBeenCalledTimes(1);
    expect(mark.mock.calls[0]!.slice(1)).toEqual([shared.id, NOW, new Date("2026-12-22T11:50:00Z")]);
  });

  it("writes at most once every 10 minutes", async () => {
    await notePreviewOpened({ ...shared, lastOpenedAt: "2026-12-22T11:55:00+00:00" }, FIREFOX, NOW);
    expect(mark).not.toHaveBeenCalled();
    await notePreviewOpened({ ...shared, lastOpenedAt: "2026-12-22T11:49:00+00:00" }, FIREFOX, NOW);
    expect(mark).toHaveBeenCalledTimes(1);
  });

  it("leaves the editor's own links alone", async () => {
    await notePreviewOpened({ ...shared, purpose: "editor" }, FIREFOX, NOW);
    expect(mark).not.toHaveBeenCalled();
  });

  it.each(["Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)", "WhatsApp/2.23.20.0", "TelegramBot (like TwitterBot)"])(
    "doesn't count %s, which only fetched a pasted link",
    async (userAgent) => {
      await notePreviewOpened(shared, userAgent, NOW);
      expect(mark).not.toHaveBeenCalled();
    },
  );

  it("reports a failed write and never throws", async () => {
    answer = async () => ({ error: { message: "read-only" } });
    await notePreviewOpened(shared, FIREFOX, NOW);
    answer = async () => {
      throw new Error("no connection");
    };
    await notePreviewOpened(shared, null, NOW);
    expect(report.mock.calls.map((call) => call[1])).toEqual(["cms.preview-opened", "cms.preview-opened"]);
  });
});
