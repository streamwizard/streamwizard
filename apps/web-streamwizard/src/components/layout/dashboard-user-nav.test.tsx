import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { DashboardUserNav } from "./dashboard-user-nav";

test("the user menu opens from a button, so a keyboard reaches Log out", () => {
  const html = renderToStaticMarkup(<DashboardUserNav username="modmaya" profile_img="" />);
  expect(html).toMatch(/^<button [^>]*aria-haspopup="menu"/);
  expect(html).toContain("modmaya");
});
