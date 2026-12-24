import type { MessageField, Refusal } from "@/lib/discord/messages/refusal";

/** Why the last save or post didn't work, next to the field it is about. */
export function RefusalNote({ refused, field }: { refused: Refusal | null; field: MessageField }) {
  if (refused?.field !== field) return null;
  return (
    <p role="alert" className="text-destructive text-sm">
      {refused.text}
    </p>
  );
}
