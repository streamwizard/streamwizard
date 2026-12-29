import { expect, test } from "bun:test";
import { validateMessage } from "./limits";
import { planDiscordMessages } from "./plan";
import { getTheme } from "./themes";
import { parseBuiltMessage } from "./schema";
import { resolveMessage } from "./variables";

// A message as it sits in the database, from before fold-outs and short
// variables existed, and what the bot has always made of it. The expected side
// was written out by the code of that time. An edit of a message in a channel
// builds on it, so it may not change.

const STORED = {
  version: 1,
  themeId: "lofi-dusk",
  elements: [
    { id: "e1", type: "banner", text: " Welcome to [server.name] ", image: null },
    {
      id: "e2",
      type: "embed",
      title: "Hi {user}, this is [server.name]",
      description: "Read the **rules**. {member_count} [server.member_count] [oops.typo] @everyone",
      color: 9520895,
      fields: [
        { id: "f1", name: "Watch", value: "[Twitch](https://twitch.tv/x)", inline: true },
        { id: "f2", name: "Follow", value: "{server}", inline: false },
      ],
      footer: "[server.name]",
    },
    { id: "e3", type: "embed", title: "", description: "Second", color: 0, fields: [], footer: " " },
    {
      id: "e4",
      type: "buttons",
      buttons: [
        { id: "b1", kind: "link", label: "Site of [server.name]", url: "https://streamwizard.org" },
        { id: "b2", kind: "action", label: "Check", action: "link_account", style: "primary" },
        { id: "b3", kind: "action", label: "Ticket", action: "create_ticket", style: "danger" },
      ],
    },
    { id: "e5", type: "banner", text: "", image: { url: "https://cdn.example/discord-banners/1/a.gif" } },
    { id: "e6", type: "buttons", buttons: [{ id: "b4", kind: "link", label: "Alone", url: "https://twitch.tv/x" }] },
  ],
};

const EXPECTED = [
  {
    kind: "banner",
    elementId: "e1",
    source: { kind: "theme", theme: getTheme("lofi-dusk") },
    altText: "Welcome to Wizards {user}",
    // Stored before words could be on a banner, so it goes out without them.
    words: null,
  },
  {
    kind: "embeds",
    elementIds: ["e2", "e3", "e4"],
    embeds: [
      {
        title: "Hi {user}, this is Wizards {user}",
        description: "Read the **rules**. {member_count} 1,204 [oops.typo] @everyone",
        color: 9520895,
        fields: [
          { name: "Watch", value: "[Twitch](https://twitch.tv/x)", inline: true },
          { name: "Follow", value: "{server}", inline: false },
        ],
        footer: { text: "Wizards {user}" },
      },
      { description: "Second", color: 0 },
    ],
    components: [
      {
        type: 1,
        components: [
          { type: 2, style: 5, label: "Site of Wizards {user}", url: "https://streamwizard.org" },
          { type: 2, style: 1, label: "Check", custom_id: "built:link_account:b2" },
          { type: 2, style: 4, label: "Ticket", custom_id: "built:create_ticket:b3" },
        ],
      },
    ],
  },
  { kind: "banner", elementId: "e5", source: { kind: "upload", url: "https://cdn.example/discord-banners/1/a.gif" }, altText: "", words: null },
  {
    kind: "embeds",
    elementIds: ["e6"],
    embeds: [],
    components: [{ type: 1, components: [{ type: 2, style: 5, label: "Alone", url: "https://twitch.tv/x" }] }],
  },
];

test("a stored message without fold-outs keeps its exact output", () => {
  const message = parseBuiltMessage(STORED);
  if (!message) throw new Error("the stored message no longer parses");
  const resolved = resolveMessage(message, { "server.name": "Wizards {user}", "server.member_count": "1,204" });
  expect(validateMessage(resolved)).toEqual([]);
  // As text, so an extra empty key would show too.
  expect(JSON.stringify(planDiscordMessages(resolved))).toBe(JSON.stringify(EXPECTED));
});
