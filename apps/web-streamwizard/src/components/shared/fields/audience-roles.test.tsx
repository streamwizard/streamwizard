import { expect, test } from "bun:test";
import { AUDIENCE_ROLE_LABELS, AUDIENCE_ROLES, AudienceSchema } from "@repo/workflows/audience/schema";
import { renderToStaticMarkup } from "react-dom/server";
import { AudienceRoles } from "./audience-roles";

const audience = AudienceSchema.parse({ roles: ["vip"] });
const offered = (streamerAlways: boolean) => {
  const html = renderToStaticMarkup(<AudienceRoles audience={audience} streamerAlways={streamerAlways} onUpdate={() => {}} />);
  return AUDIENCE_ROLES.filter((role) => html.includes(`${AUDIENCE_ROLE_LABELS[role]}</button>`));
};

test("workflows offer every role there is, and commands all but the streamer, who always may", () => {
  const roles = AUDIENCE_ROLES.filter((role) => role !== "everyone");
  expect(offered(false)).toEqual(roles);
  expect(offered(true)).toEqual(roles.filter((role) => role !== "broadcaster"));
});
