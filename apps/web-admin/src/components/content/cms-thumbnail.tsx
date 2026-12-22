import Image from "next/image";
import type { CmsMediaItem } from "@/lib/cms/media/media-items";

interface CmsThumbnailProps {
  item: CmsMediaItem;
  /** How wide it is shown, as in the `sizes` of an img. */
  sizes: string;
}

/**
 * A small copy of a CMS image, made on this server and kept there. An animated
 * image can't be made smaller: it comes as it is.
 */
export function CmsThumbnail({ item, sizes }: CmsThumbnailProps) {
  // No address: this environment has no CDN set up.
  if (!item.url) return <div className="aspect-video w-full bg-muted" />;
  return (
    <Image
      src={item.url}
      alt={item.alt}
      width={384}
      height={216}
      sizes={sizes}
      className="aspect-video w-full bg-muted object-contain"
    />
  );
}
