import { SERVER_ROUTES } from "@repo/discord-bot-client/contract";
import { isBirthdayButtonId } from "@repo/discord-message";
import { serverRoute } from "@/http/server-route";
import type { BotFeature } from "@/modules/servers/feature";
import { isBirthdayForm, openBirthdayForm, saveBirthdayForm } from "./form";
import { checkBirthdays } from "./setup";
import { testBirthday } from "./test-birthday";

// The morning posts go out from jobs.ts, and somebody who leaves takes their
// birthday with them (modules/privacy/leavers.ts).

export const birthdaysFeature: BotFeature = {
  name: "birthdays",
  inOwnServer: false,
  inStreamerServers: "birthdays",
  commands: ["birthday"],
  components: [
    { matches: isBirthdayButtonId, button: openBirthdayForm },
    { matches: isBirthdayForm, form: saveBirthdayForm },
  ],
  serverRoutes: [
    serverRoute(SERVER_ROUTES.testBirthday, async ({ guild, access }) => {
      const { user_id: userId, added_by_discord_user_id: addedBy } = access.server.server;
      return { ok: true as const, ...(await testBirthday(guild, userId, addedBy)) };
    }),
  ],
  update: checkBirthdays,
};
