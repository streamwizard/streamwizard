import type { TwitchApi } from "@repo/twitch-api";
import type { CommandAction } from "./builtins";
import type { EditCommands } from "./edit";
import type { TwitchFacts } from "./twitch";

/** Twitch's own limit for a title. */
const TITLE_MAX = 140;

export type ActionInput = {
  userId: string;
  broadcasterId: string;
  /** What somebody typed after the command. */
  text: string;
  api: TwitchApi;
  twitch: TwitchFacts;
  editCommands: EditCommands;
};

/** Values for the answer, by the last part of their path. Or `say`: this instead of the answer. */
export type ActionResult = { values: Record<string, string> } | { say: string };

/** What a default command does before it answers. Throws when Twitch or the database doesn't answer. */
export const RUN_ACTION: Record<CommandAction, (input: ActionInput) => Promise<ActionResult>> = {
  async shoutout({ api, text }) {
    const login = text.split(/\s+/)[0]?.replace(/^@/, "").toLowerCase() ?? "";
    if (!/^[a-z0-9_]{1,25}$/.test(login)) return { say: "Who is it for? Type their Twitch name after the command." };
    const user = await api.search.lookupUserByLogin(login);
    if (!user) return { say: `There's no ${login} on Twitch.` };
    const channel = await api.channels.getChannelInformation(user.id);
    return { values: { target: user.display_name, target_link: `twitch.tv/${user.login}`, target_game: channel?.game_name ?? "" } };
  },

  async set_title({ api, twitch, broadcasterId, text }) {
    if (!text) return { say: "Type the new title after the command." };
    if (text.length > TITLE_MAX) return { say: `A title can have ${TITLE_MAX} characters. This one has ${text.length}.` };
    await api.channels.updateChannelInfo(broadcasterId, { title: text });
    twitch.forgetChannel();
    return { values: { title: text } };
  },

  async set_game({ api, twitch, broadcasterId, text }) {
    if (!text) return { say: "Type the game after the command." };
    const found = await api.search.searchCategories(text);
    const game = found.find(({ name }) => name.toLowerCase() === text.toLowerCase()) ?? found[0];
    if (!game) return { say: "Twitch doesn't know that game." };
    await api.channels.updateChannelInfo(broadcasterId, { game_id: game.id });
    twitch.forgetChannel();
    return { values: { game: game.name } };
  },

  async clip({ api, twitch }) {
    if (!(await twitch.liveSince())) return { say: "You can only make a clip while the stream is live." };
    const { data } = await api.clips.createClip();
    const [clip] = data;
    if (!clip) throw new Error("Twitch made no clip");
    return { values: { clip: `https://clips.twitch.tv/${clip.id}` } };
  },

  edit_commands: async ({ editCommands, userId, text }) => ({ say: await editCommands(userId, text) }),
};
