import { useId } from "react";
import { contentPath } from "@repo/cms";
import { Card, CardContent, Label } from "@repo/ui";
import { SearchPreview } from "@repo/ui/components/search-preview";
import { LIMITS, type ContentType } from "@/lib/cms/draft";
import { FormField, fieldState } from "../../form-field";
import type { EditorImage } from "../content-editor";
import { useFields } from "../checks/field-checks";
import { Counter } from "../counter";
import { Checkbox, Input, Textarea } from "../lockable";
import type { DetailsProps } from "./editor-sidebar";
import { ImageField } from "./image-field";

interface SeoTabProps extends DetailsProps {
  type: ContentType;
  og: EditorImage | null;
  onPickOg: () => void;
}

/** What search engines and link previews show. */
export function SeoTab({ type, draft, set, og, onPickOg }: SeoTabProps) {
  const uid = useId();
  const field = useFields();
  return (
    <Card>
      <CardContent className="space-y-5">
        <div className="space-y-2">
          <p className="text-sm font-medium">In search results</p>
          <SearchPreview
            title={draft.seoTitle.trim() || draft.title.trim()}
            description={draft.seoDescription.trim() || draft.excerpt.trim() || draft.summary.trim()}
            path={contentPath(type, draft.slug)}
          />
        </div>
        <FormField
          {...field("seoTitle")}
          htmlFor={`${uid}-seo-title`}
          hint={
            <>
              Empty: the title is used. Around 60 characters shows in full.{" "}
              <Counter value={draft.seoTitle} max={LIMITS.seoTitle} />
            </>
          }
        >
          <Input
            id={`${uid}-seo-title`}
            value={draft.seoTitle}
            {...fieldState(`${uid}-seo-title`, draft.seoTitle.length > LIMITS.seoTitle)}
            placeholder={draft.title}
            onChange={(event) => set("seoTitle", event.target.value)}
          />
        </FormField>
        <FormField
          {...field("seoDescription")}
          htmlFor={`${uid}-seo-description`}
          hint={
            <>
              Empty: the excerpt is used. Around 155 characters shows in full.{" "}
              <Counter value={draft.seoDescription} max={LIMITS.seoDescription} />
            </>
          }
        >
          <Textarea
            id={`${uid}-seo-description`}
            value={draft.seoDescription}
            {...fieldState(`${uid}-seo-description`, draft.seoDescription.length > LIMITS.seoDescription)}
            rows={3}
            placeholder={draft.excerpt}
            onChange={(event) => set("seoDescription", event.target.value)}
          />
        </FormField>
        <ImageField
          {...field("ogAssetId")}
          id={`${uid}-og`}
          hint="Empty: one is generated from the title. 1200 × 630."
          image={og}
          onPick={onPickOg}
          onClear={() => set("ogAssetId", null)}
        />
        <FormField
          {...field("canonicalUrl")}
          htmlFor={`${uid}-canonical`}
          hint="Only when this post first appeared somewhere else. Empty: this page."
        >
          <Input
            id={`${uid}-canonical`}
            type="url"
            value={draft.canonicalUrl}
            {...fieldState(`${uid}-canonical`, field("canonicalUrl").error !== null)}
            placeholder="https://"
            onChange={(event) => set("canonicalUrl", event.target.value)}
          />
        </FormField>
        <div className="flex items-start gap-2">
          <Checkbox
            id={`${uid}-noindex`}
            checked={draft.noindex}
            onCheckedChange={(checked) => set("noindex", checked === true)}
          />
          <div className="grid gap-0.5">
            <Label htmlFor={`${uid}-noindex`}>{field("noindex").label}</Label>
            <p className="text-xs text-muted-foreground">
              The page stays reachable by link but asks not to be indexed.
            </p>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
