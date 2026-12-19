import Image from "next/image";
import type { ChallengeImage } from "@/lib/cms/challenge";
import { cn } from "@/lib/utils";

// Screenshots of a challenge, two to a row. With an odd count the first one
// runs full width, so the grid never ends on a gap. Each opens the full-size
// file in a new tab: no lightbox to load for a handful of images.

export function ChallengeGallery({ images, title }: { images: ChallengeImage[]; title: string }) {
  const odd = images.length % 2 === 1;
  return (
    <ul className="grid gap-4 sm:grid-cols-2">
      {images.map((image, index) => {
        const wide = odd && index === 0;
        const label = image.alt || `${title}, screenshot ${index + 1}`;
        return (
          <li key={image.src} className={cn(wide && "sm:col-span-2")}>
            <a
              href={image.src}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={`${label} (opens full size)`}
              className="group relative block aspect-video overflow-hidden rounded-xl border border-white/[0.08] bg-black transition-colors hover:border-white/[0.2] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            >
              <Image
                src={image.src}
                alt={image.alt}
                fill
                sizes={wide ? "(min-width: 768px) 720px, 100vw" : "(min-width: 768px) 360px, 100vw"}
                className="object-cover transition-transform duration-300 group-hover:scale-[1.02] motion-reduce:transition-none"
              />
            </a>
          </li>
        );
      })}
    </ul>
  );
}
