export type ReadEmoji = { kind: "text"; text: string } | { kind: "image"; name: string; url: string };

/** One of a server is saved as "<:name:id>", with an "a" in front when it moves. Any other one is just itself. */
export function readEmoji(written: string): ReadEmoji {
  const [, name, id] = /^<a?:(\w{1,32}):(\d{1,20})>$/.exec(written) ?? [];
  return name && id ? { kind: "image", name, url: `https://cdn.discordapp.com/emojis/${id}.webp?size=48` } : { kind: "text", text: written };
}
