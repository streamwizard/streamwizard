import type { APIGuildMember } from "discord.js";

// Who has the roles that workflows in one server listen to. Discord says which
// roles a member has after a change, never what changed, and discord.js only
// knows the members it came across since the bot started. So this keeps the ids
// of who has such a role, and nothing about anybody else: small, also for a
// server with 100,000 members.

export interface RoleChange {
  roleId: string;
  change: "gained" | "lost";
}

/** The member list being read, for the roles that wait for it. */
class Reading {
  constructor(readonly roleIds: readonly string[]) {}

  /** Everybody up to this id was on the pages that came in. */
  private upTo = 0n;
  /** Whose roles an event told in the meantime. That is newer than the list. */
  private readonly heard = new Set<string>();

  knows = (memberId: string): boolean => this.heard.has(memberId) || BigInt(memberId) <= this.upTo;
  hear = (memberId: string): void => void this.heard.add(memberId);

  /** The members on a page that the list tells something new about. */
  take(page: readonly APIGuildMember[]): APIGuildMember[] {
    const news = page.filter(({ user }) => !this.heard.has(user.id));
    for (const { user } of page) if (BigInt(user.id) > this.upTo) this.upTo = BigInt(user.id);
    return news;
  }
}

interface WatchedRole {
  holders: Set<string>;
  /** Null once the whole list was read. */
  reading: Reading | null;
}

export class RoleHolders {
  private readonly roles = new Map<string, WatchedRole>();

  /**
   * Watches exactly these roles. Gives back what the member list has to be read
   * for with `fill`. Null when no role is new.
   */
  watch(roleIds: ReadonlySet<string>): Reading | null {
    for (const roleId of this.roles.keys()) if (!roleIds.has(roleId)) this.roles.delete(roleId);
    const added = [...roleIds].filter((roleId) => !this.roles.has(roleId));
    if (added.length === 0) return null;
    const reading = new Reading(added);
    for (const roleId of added) this.roles.set(roleId, { holders: new Set(), reading });
    return reading;
  }

  /**
   * Takes in the member list for new roles. When it fails they are given up,
   * so the next `watch` starts them anew. Stops early when none of them is
   * watched any more.
   */
  async fill(reading: Reading, pages: AsyncIterable<readonly APIGuildMember[]>): Promise<void> {
    // Not by id: a role that was given up and came back waits for another reading.
    const watched = () => [...this.roles].filter(([, role]) => role.reading === reading);
    // It can have waited in line for a while.
    if (watched().length === 0) return;
    try {
      for await (const page of pages) {
        const roles = watched();
        if (roles.length === 0) return;
        for (const { user, roles: theirs } of reading.take(page)) {
          for (const [roleId, { holders }] of roles) if (theirs.includes(roleId)) holders.add(user.id);
        }
      }
      for (const [, role] of watched()) role.reading = null;
    } catch (error) {
      for (const [roleId] of watched()) this.roles.delete(roleId);
      throw error;
    }
  }

  /** Discord told which roles a member has now. Gives back what changed, without the roles nobody knew they had or hadn't. */
  update(memberId: string, roleIds: readonly string[]): RoleChange[] {
    const changes: RoleChange[] = [];
    for (const [roleId, { holders, reading }] of this.roles) {
      const [had, has] = [holders.has(memberId), roleIds.includes(roleId)];
      if (has) holders.add(memberId);
      else holders.delete(memberId);
      if (had !== has && (reading?.knows(memberId) ?? true)) changes.push({ roleId, change: has ? "gained" : "lost" });
    }
    // Only now: each role above had to compare with what was known before.
    for (const { reading } of this.roles.values()) reading?.hear(memberId);
    return changes;
  }

  /** Somebody left the server, or came in with the roles they have. That isn't a change. */
  set(memberId: string, roleIds: readonly string[]): void {
    this.update(memberId, roleIds);
  }
}
