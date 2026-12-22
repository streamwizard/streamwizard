import type { RevisionImages } from "@/lib/cms/revisions/names";

function Picture({ id, label, images }: { id: string; label: string; images: RevisionImages }) {
  const url = images[id];
  return (
    <figure className="w-40 max-w-full space-y-1">
      {url ? (
        // eslint-disable-next-line @next/next/no-img-element -- our own CDN, any size
        <img src={url} alt={`${label}: the picture`} loading="lazy" className="max-h-32 w-full rounded-md border object-contain" />
      ) : (
        <div className="flex h-24 items-center justify-center rounded-md border border-dashed px-2 text-center text-xs text-muted-foreground">
          This picture was deleted
        </div>
      )}
      <figcaption className="text-xs text-muted-foreground">{label}</figcaption>
    </figure>
  );
}

/** The picture then and now, side by side. One of them when it came or went. */
export function ImagePair({ from, to, images }: { from: string | null; to: string | null; images: RevisionImages }) {
  if (from === to) return to && <Picture id={to} label="In both" images={images} />;
  return (
    <div className="flex flex-wrap items-end gap-3">
      {from && <Picture id={from} label="Removed" images={images} />}
      {to && <Picture id={to} label="Added" images={images} />}
    </div>
  );
}
