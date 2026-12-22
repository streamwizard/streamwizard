import { objectPosition, type FocusPoint } from "@repo/cms/focus-point";
import { AvatarImage } from "@repo/ui/components/ui/avatar";

/** An author's picture, cropped the way the site does it. Goes in an Avatar. */
export function AuthorAvatarImage({ image, alt }: { image: { url: string; focus: FocusPoint }; alt: string }) {
  return (
    <AvatarImage
      src={image.url}
      alt={alt}
      className="object-cover"
      style={{ objectPosition: objectPosition(image.focus) }}
    />
  );
}
