import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import ErrorPage from "@/app/error/page";
import config from "./next.config";

test("the image cache on disk has a fixed maximum size", () => {
  expect((config as { images: { maximumDiskCacheSize?: number } }).images.maximumDiskCacheSize).toBe(512 * 1024 * 1024);
});

test("a resized image is kept for a week", () => {
  expect((config as { images: { minimumCacheTTL?: number } }).images.minimumCacheTTL).toBe(604_800);
});

test("next/image takes the icons of Discord servers, and nothing else of Discord's", () => {
  const { remotePatterns } = (config as { images: { remotePatterns: { protocol: string; hostname: string; pathname?: string }[] } }).images;
  expect(remotePatterns.filter(({ hostname }) => hostname.includes("discord"))).toEqual([
    { protocol: "https", hostname: "cdn.discordapp.com", pathname: "/icons/**" },
  ]);
});

test("an approval that came too late or twice goes to the page that says so", async () => {
  type Rule = { source: string; has: { key: string; value: string }[]; destination: string; permanent: boolean };
  const rules = await (config as unknown as { redirects: () => Promise<Rule[]> }).redirects();
  const [late] = rules.filter(({ source }) => source === "/");
  expect(late).toMatchObject({ has: [{ key: "error_code" }], destination: "/error?code=expired", permanent: false });
  const matches = ["bad_oauth_state", "flow_state_already_used", "flow_state_expired", "user_banned"].map((code) => new RegExp(`^${late!.has[0]!.value}$`).test(code));
  expect(matches).toEqual([true, true, true, false]);
  const page = await ErrorPage({ searchParams: Promise.resolve({ code: "expired" }) });
  expect(renderToStaticMarkup(page)).toContain("good for five minutes, and for one try");
});
