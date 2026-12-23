import { embedSrc, type Embed } from "@repo/cms";
import type { PlaceAttribute } from "@/lib/cms/place-attribute";
import { cn } from "@/lib/utils";

// A YouTube video or Twitch clip/VOD as a lazy 16:9 iframe. The article
// renderer uses it for embed nodes, the challenge page for its trailer.

const EMBED_TITLES: Record<Embed["provider"], string> = {
  youtube: "YouTube video",
  twitch_clip: "Twitch clip",
  twitch_video: "Twitch video",
};

export function EmbedFrame({
  embed,
  parentHost,
  title,
  className,
  place,
}: {
  embed: Embed;
  /** This site's hostname: Twitch embeds only play when they are told it. */
  parentHost: string;
  title?: string;
  className?: string;
  /** Where it is in the post, in the editor's preview. */
  place?: PlaceAttribute;
}) {
  return (
    <div
      className={cn("not-prose aspect-video overflow-hidden rounded-xl border border-foreground/[0.08] bg-black", className)}
      {...place}
    >
      <iframe
        src={embedSrc(embed, parentHost)}
        title={title ?? EMBED_TITLES[embed.provider]}
        loading="lazy"
        allow="fullscreen; picture-in-picture"
        referrerPolicy="strict-origin-when-cross-origin"
        className="size-full"
      />
    </div>
  );
}
