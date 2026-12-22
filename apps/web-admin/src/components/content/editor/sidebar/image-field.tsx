import { ImagePlus, X } from "lucide-react";
import { objectPosition } from "@repo/cms/focus-point";
import type { EditorImage } from "../content-editor";
import { FormField } from "../../form-field";
import { EditButton } from "../lockable";

export function ImageField({
  id,
  hint,
  image,
  onPick,
  onClear,
  ...field
}: {
  hint: string;
  image: EditorImage | null;
  onPick: () => void;
  onClear: () => void;
  id: string;
} & Pick<React.ComponentProps<typeof FormField>, "label" | "field" | "error" | "onLeave">) {
  return (
    <FormField id={id} hint={hint} {...field}>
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
        <EditButton
          type="button"
          variant="outline"
          size="sm"
          className="h-11 md:h-8"
          onClick={onPick}
          aria-describedby={`${id}-hint ${id}-error`}
        >
          {image ? "Change" : "Choose"}
        </EditButton>
        {image && (
          <EditButton type="button" variant="ghost" size="sm" className="h-11 md:h-8" onClick={onClear}>
            <X aria-hidden />
            Remove
          </EditButton>
        )}
      </div>
    </FormField>
  );
}
