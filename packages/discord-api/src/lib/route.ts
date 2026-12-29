const ID = /^[\w-]+$/;

/** A path with ids in it. Anything that can't be one id is refused, so a stored or posted value can't lead to another address. */
export function route(strings: TemplateStringsArray, ...ids: string[]): string {
  return String.raw(
    { raw: strings },
    ...ids.map((id) => {
      if (!ID.test(id)) throw new Error("Not a Discord id");
      return id;
    }),
  );
}

/** The path segment before an id says what the id is of. */
const SEGMENTS = {
  guilds: "guildId",
  channels: "channelId",
  messages: "messageId",
  // Comes after "messages" in a path, and then this one has the id.
  pins: "messageId",
  // A poll goes by the id of its message.
  polls: "messageId",
  members: "userId",
  member: "userId",
  roles: "roleId",
  "scheduled-events": "eventId",
} as const;

export type RouteIds = Partial<Record<(typeof SEGMENTS)[keyof typeof SEGMENTS], string>>;

/** The ids in a path made with `route`. */
export function idsInRoute(path: string): RouteIds {
  const segments = path.split("?")[0]!.split("/");
  const ids: RouteIds = {};
  for (const [segment, name] of Object.entries(SEGMENTS)) {
    const at = segments.indexOf(segment);
    const id = at < 0 ? undefined : segments[at + 1];
    if (id && ID.test(id)) ids[name] = id;
  }
  return ids;
}
