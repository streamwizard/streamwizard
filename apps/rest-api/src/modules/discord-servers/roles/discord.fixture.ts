import { DiscordErrorCode } from "@repo/discord-api";
import { DiscordPermission } from "@repo/discord-api/permissions";

// A Discord in memory for the tests of the roles: servers with members who have
// roles. It keeps every rule that matters here: the bot only changes roles
// below its own, and only with Manage Roles.

const API = "https://discord.com/api/v10";
export const BOT = "999";
/** The bot's own role, in the middle of the list. */
const BOT_ROLE = { id: "50", position: 50, managed: true, permissions: String(DiscordPermission.ManageRoles) };

export interface FakeRole {
  id: string;
  position: number;
  managed: boolean;
  permissions: string;
}

export const refuse = (status: number, code: number, headers: Record<string, string> = {}): Response =>
  Response.json({ message: "Refused", code }, { status, headers });
export const slowDown = (seconds: number): Response =>
  Response.json({ message: "You are being rate limited.", retry_after: seconds, global: false }, { status: 429 });

export function createDiscord() {
  const servers = new Map<string, { roles: Map<string, FakeRole>; members: Map<string, Set<string>> }>();
  /** Every request, as "GET 1/members/5". */
  const requests: { at: number; what: string; status: number }[] = [];
  /** Every role change that went through, as "+ anna 10". */
  const changes: string[] = [];
  const rules = {
    /** Answers this instead of doing it. */
    instead: (_method: string, _path: string): Response | null => null,
    /** Called right before a role changes. */
    beforeChange: () => {},
  };

  const at = (guildId: string) => {
    const server = servers.get(guildId);
    if (!server) throw new Error(`No server ${guildId} in this test`);
    return server;
  };

  function answer(method: string, path: string): Response {
    if (path === "/users/@me") return Response.json({ id: BOT });
    const [, guildId = "", rest = ""] = /^\/guilds\/(\d+)\/?([^?]*)/.exec(path) ?? [];
    const server = servers.get(guildId);
    if (!server) return refuse(404, DiscordErrorCode.UnknownGuild);
    if (rest === "") return Response.json({ id: guildId, owner_id: "1" });
    if (rest === "roles") return Response.json([...server.roles.values()]);

    const [, memberId = "", , roleId] = /^members\/(\w+)(\/roles\/(\d+))?$/.exec(rest) ?? [];
    const member = server.members.get(memberId);
    if (!member) return refuse(404, DiscordErrorCode.UnknownMember);
    if (!roleId) return Response.json({ roles: [...member] });

    const role = server.roles.get(roleId);
    if (!role) return refuse(404, DiscordErrorCode.UnknownRole);
    const held = [...(server.members.get(BOT) ?? [])].flatMap((id) => server.roles.get(id) ?? []);
    const canManage = held.some((own) => (BigInt(own.permissions) & DiscordPermission.ManageRoles) !== 0n);
    if (!canManage || role.managed || role.position >= Math.max(...held.map((own) => own.position))) {
      return refuse(403, DiscordErrorCode.MissingPermissions);
    }
    rules.beforeChange();
    if (method === "PUT") member.add(roleId);
    else member.delete(roleId);
    changes.push(`${method === "PUT" ? "+" : "-"} ${memberId} ${roleId}`);
    return new Response(null, { status: 204 });
  }

  return {
    rules,
    requests,
    changes,
    fetch: (async (url: string, init: RequestInit = {}) => {
      if (!url.startsWith(API)) throw new Error(`A request to somewhere else: ${url}`);
      const path = url.slice(API.length);
      const method = init.method ?? "GET";
      const response = rules.instead(method, path) ?? answer(method, path);
      requests.push({ at: Date.now(), what: `${method} ${path}`, status: response.status });
      return response;
    }) as typeof globalThis.fetch,
    /** A server with the bot in it, the roles 10, 11 and 12 below the bot's own, and these members. */
    addServer: (guildId: string, members: string[] = []) => {
      const roles = [
        { id: guildId, position: 0, managed: false, permissions: "0" },
        ...["10", "11", "12"].map((id) => ({ id, position: Number(id), managed: false, permissions: "0" })),
        BOT_ROLE,
      ];
      servers.set(guildId, {
        roles: new Map(roles.map((role) => [role.id, { ...role }])),
        members: new Map([
          [BOT, new Set([BOT_ROLE.id])],
          ...members.map((id): [string, Set<string>] => [id, new Set()]),
        ]),
      });
    },
    /** The bot is thrown out, or the server is deleted. */
    removeServer: (guildId: string) => void servers.delete(guildId),
    role: (guildId: string, roleId: string, change: Partial<FakeRole>) => {
      const role = at(guildId).roles.get(roleId) ?? { id: roleId, position: 1, managed: false, permissions: "0" };
      at(guildId).roles.set(roleId, { ...role, ...change });
    },
    deleteRole: (guildId: string, roleId: string) => {
      at(guildId).roles.delete(roleId);
      for (const held of at(guildId).members.values()) held.delete(roleId);
    },
    join: (guildId: string, memberId: string) => void at(guildId).members.set(memberId, new Set()),
    leave: (guildId: string, memberId: string) => void at(guildId).members.delete(memberId),
    /** Somebody else in the server gives a role by hand. */
    giveByHand: (guildId: string, memberId: string, roleId: string) =>
      void at(guildId).members.get(memberId)?.add(roleId),
    rolesOf: (guildId: string, memberId: string): string[] => [...(at(guildId).members.get(memberId) ?? [])].sort(),
    /** Who has a role. */
    withRole: (guildId: string, roleId: string): string[] =>
      [...at(guildId).members].filter(([, held]) => held.has(roleId)).map(([id]) => id),
    /** The answers Discord counts against our address. */
    refusals: () => requests.filter(({ status }) => [401, 403, 429].includes(status)),
  };
}
