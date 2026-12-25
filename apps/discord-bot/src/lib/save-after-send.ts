/** How long to wait before each new try. */
const WAITS_MS = [1000, 3000];

/**
 * Saves what was just posted in Discord, in three tries: without the message's
 * id the next post would be a second message. Throws when none of them worked.
 */
export async function saveAfterSend(save: () => Promise<void>): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await save();
    } catch (error) {
      const waitMs = WAITS_MS[attempt];
      if (waitMs === undefined) throw error;
      await Bun.sleep(waitMs);
    }
  }
}
