import { TwitchApiBaseClient } from "./base-client";

/** Block User's optional reason. */
export type BlockReason = "harassment" | "spam" | "other";

/** The broadcaster's own account: blocks and the channel bio. */
export class TwitchUsersClient extends TwitchApiBaseClient {
  constructor(broadcaster_id: string | null = null) {
    super(broadcaster_id);
  }

  /** Blocks a user from whispering and chatting with the broadcaster. Needs user:manage:blocked_users. */
  async blockUser(userId: string, reason?: BlockReason): Promise<void> {
    await this.clientApi().put("/users/blocks", null, {
      params: { target_user_id: userId, source_context: "chat", ...(reason ? { reason } : {}) },
    });
  }

  /** Lifts a block. Twitch ignores a user who wasn't blocked. Needs user:manage:blocked_users. */
  async unblockUser(userId: string): Promise<void> {
    await this.clientApi().delete("/users/blocks", { params: { target_user_id: userId } });
  }

  /** Sets the channel bio (300 characters; Twitch drops line breaks). Needs user:edit. */
  async updateDescription(description: string): Promise<void> {
    await this.clientApi().put("/users", null, { params: { description } });
  }
}
