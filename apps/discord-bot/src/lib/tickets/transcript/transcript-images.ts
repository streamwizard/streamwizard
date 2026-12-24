import { AttachmentBuilder } from "discord.js";
import { reportError } from "@repo/sentry";
import type { DiscordTicketMessage } from "@repo/supabase/queries/tickets/tickets";

/** Discord takes ten files with one message, and the conversation itself is one of them. */
const MAX_IMAGES = 9;

const savedImages = ({ attachments }: Pick<DiscordTicketMessage, "attachments">): { name: string; url: string }[] =>
  (Array.isArray(attachments) ? attachments : []).flatMap((file) =>
    file && typeof file === "object" && !Array.isArray(file) && typeof file.url === "string" && typeof file.name === "string"
      ? [{ name: file.name, url: file.url }]
      : [],
  );

/** The images that were saved with a conversation, newest left out when there are too many. One that can't be read is skipped. */
export async function readTranscriptImages(ticketId: string, rows: Pick<DiscordTicketMessage, "attachments">[]): Promise<AttachmentBuilder[]> {
  const images = await Promise.all(
    rows
      .flatMap(savedImages)
      .slice(0, MAX_IMAGES)
      .map(async ({ name, url }) => {
        try {
          const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
          if (!response.ok) throw new Error(`The saved image answered ${response.status}`);
          return [new AttachmentBuilder(Buffer.from(await response.arrayBuffer()), { name })];
        } catch (error) {
          reportError(error, "discord-bot tickets: transcript image", { ticketId });
          return [];
        }
      }),
  );
  return images.flat();
}
