import { commandParts } from "@/lib/minecraft/commands";
import { cn } from "@/lib/utils";

// A command as a player types it: monospace, with placeholders like
// `[letter]` or `<value>` muted (or in `argClassName`).

export function CommandText({
  command,
  className,
  argClassName,
}: {
  command: string;
  className?: string;
  argClassName?: string;
}) {
  return (
    <code className={cn("font-mono text-foreground [overflow-wrap:anywhere]", className)}>
      {commandParts(command).map((part, index) =>
        part.arg ? (
          <span key={index} className={cn("text-muted-foreground", argClassName)}>
            {part.text}
          </span>
        ) : (
          part.text
        ),
      )}
    </code>
  );
}
