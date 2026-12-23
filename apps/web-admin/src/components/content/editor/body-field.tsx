import { CONTENT_TYPES, type ContentType, type Doc } from "@repo/cms";
import { Label } from "@repo/ui";
import { BODY } from "@/lib/cms/revisions/live-marks";
import { TextMarks } from "./live-marks/text-marks";
import { RichTextEditor } from "./rich-text-editor";

interface BodyFieldProps {
  type: ContentType;
  /** What the editor opens with. It owns its text after that. */
  initial: Doc;
  onChange: (body: Doc) => void;
  readOnly: boolean;
}

/** The text of a post. A guide has its sections below it, so there it is the intro. */
export function BodyField({ type, initial, onChange, readOnly }: BodyFieldProps) {
  const { hasSections } = CONTENT_TYPES[type];
  const label = hasSections ? "Intro" : "Body";
  return (
    <div className="space-y-1.5">
      <Label>{label}</Label>
      <div className="relative">
        <RichTextEditor
          initial={initial}
          onChange={onChange}
          placeholder={hasSections ? "What will the reader have built by the end?" : "Start writing…"}
          label={label}
          contentType={type}
          readOnly={readOnly}
        />
        <TextMarks of={BODY} />
      </div>
    </div>
  );
}
