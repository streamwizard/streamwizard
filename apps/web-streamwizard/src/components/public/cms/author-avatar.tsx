import Image from "next/image";
import { cn } from "@/lib/utils";

/** An author's picture, or their first letter without one. Decorative: the name is next to it. */
export function AuthorAvatar({
  name,
  avatarUrl,
  position,
  size = 40,
  className,
}: {
  name: string;
  avatarUrl: string | null;
  /** CSS object-position: the part of the picture that stays in the circle. */
  position?: string;
  /** In pixels. */
  size?: number;
  className?: string;
}) {
  if (avatarUrl) {
    return (
      <Image
        src={avatarUrl}
        alt=""
        width={size}
        height={size}
        style={{ width: size, height: size, objectPosition: position }}
        className={cn("shrink-0 rounded-full border-2 border-background object-cover", className)}
      />
    );
  }
  return (
    <span
      aria-hidden
      style={{ width: size, height: size }}
      className={cn(
        "inline-flex shrink-0 items-center justify-center rounded-full border-2 border-background bg-muted text-sm font-medium uppercase text-muted-foreground",
        className,
      )}
    >
      {[...name.trim()][0] ?? "?"}
    </span>
  );
}
