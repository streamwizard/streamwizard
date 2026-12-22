import { ImagePlus, X } from "lucide-react";
import { objectPosition } from "@repo/cms/focus-point";
import type { EditorImage } from "../content-editor";
import { EditButton } from "../lockable";

export function ImageField({
  label,
  hint,
  image,
  onPick,
  onClear,
}: {
  label: string;
  hint: string;
  image: EditorImage | null;
  onPick: () => void;
  onClear: () => void;
}) {
  return (
    <div className="space-y-2">
      <p className="text-sm font-medium">{label}</p>
      {image ? (
        // eslint-disable-next-line @next/next/no-img-element -- CDN image in an internal tool
        <img
          src={image.url}
          alt={image.alt}
          style={{ objectPosition: objectPosition(image.focus) }}
          className="aspect-video w-full rounded-md border bg-muted object-cover"
        />
      ) : (
        <div className="flex aspect-video w-full items-center justify-center rounded-md border border-dashed text-muted-foreground">
          <ImagePlus aria-hidden className="size-6" />
        </div>
      )}
      <div className="flex gap-2">
        <EditButton type="button" variant="outline" size="sm" className="h-11 md:h-8" onClick={onPick}>
          {image ? "Change" : "Choose"}
        </EditButton>
        {image && (
          <EditButton type="button" variant="ghost" size="sm" className="h-11 md:h-8" onClick={onClear}>
            <X aria-hidden />
            Remove
          </EditButton>
        )}
      </div>
      <p className="text-xs text-muted-foreground">{hint}</p>
    </div>
  );
}
