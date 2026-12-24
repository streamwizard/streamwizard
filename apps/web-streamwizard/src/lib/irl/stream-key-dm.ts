import type { DiscordMessagePayload } from "@repo/discord-api";

const STREAMWIZARD_BLURPLE = 0x7c5cff;

/**
 * The Discord DM with a new stream key, in the order of the stream keys page:
 * the Live app first, then SRT (one connection), SRTLA (bonded) and the key.
 * Without a `host` there is no stream server yet, so there are no URLs to give.
 */
export function streamKeyDmEmbed(
  label: string,
  streamKey: string,
  host: string | null,
  manageUrl: string,
): DiscordMessagePayload {
  const urlFields = host
    ? [
        { name: "SRT URL: one connection (Larix, OBS)", value: `\`\`\`srt://${host}:8888\`\`\`` },
        { name: "SRTLA URL: bonded (Belabox, Moblin, IRLToolkit)", value: `\`\`\`srtla://${host}:5000\`\`\`` },
      ]
    : [
        {
          name: "Stream server",
          value: "Not set up yet. The URLs show up on the Manage keys page when the server is ready.",
        },
      ];

  return {
    embeds: [
      {
        title: "🔑 Your stream key",
        description: [
          "**Streaming with the StreamWizard Live app? Just sign in. The app finds your stream key by itself.**",
          "**Don't share this key. Don't show it on stream.** Anyone with it can stream as you.",
          `Other apps: here is what you need for **${label}**. Tap the key to show it.`,
        ].join("\n\n"),
        color: STREAMWIZARD_BLURPLE,
        fields: [
          ...urlFields,
          { name: "Stream key (some apps call it streamid)", value: `||\`\`\`${streamKey}\`\`\`||` },
          { name: "Key leaked?", value: "Rotate it now on the Manage keys page. Until you do, it keeps working." },
        ],
      },
    ],
    components: [{ type: 1, components: [{ type: 2, style: 5, label: "Manage keys", url: manageUrl }] }],
  };
}
