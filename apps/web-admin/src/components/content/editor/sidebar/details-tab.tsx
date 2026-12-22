import { Card, CardContent, Label, NativeSelectOption } from "@repo/ui";
import { useId } from "react";
import { LIMITS, wholeNumber, type ContentType } from "@/lib/cms/draft";
import type { SlugUse } from "@repo/cms/publish/slug-use";
import { FormField, fieldState } from "../../form-field";
import { ChipPicker, type PickerOption } from "../chip-picker";
import type { ContentEditorProps, EditorImage } from "../content-editor";
import { Counter } from "../counter";
import { LinkedFromList } from "../linked-from";
import { Input, NativeSelect, Switch, Textarea } from "../lockable";
import { ReaderCommentsSwitch } from "../reader-comments-switch";
import { SlugField } from "../slug-field";
import type { DetailsProps } from "./editor-sidebar";
import { ImageField } from "./image-field";

interface DetailsTabProps extends DetailsProps {
  id: string;
  type: ContentType;
  publishedSlug: string | null;
  slugUse: SlugUse | null;
  options: ContentEditorProps["options"];
  tagOptions: PickerOption[];
  onCreateTag: (name: string) => Promise<PickerOption | null>;
  cover: EditorImage | null;
  onPickCover: () => void;
  commentsOpen: boolean | null;
  onCommentsOpen: (open: boolean) => void;
}

/** Address, card text, cover, authors, categories and tags. */
export function DetailsTab({
  id,
  type,
  draft,
  set,
  publishedSlug,
  slugUse,
  options,
  tagOptions,
  onCreateTag,
  cover,
  onPickCover,
  commentsOpen,
  onCommentsOpen,
}: DetailsTabProps) {
  const uid = useId();
  const categoryOptions = options.categories.filter((option) => draft.categoryIds.includes(option.id));
  return (
    <Card>
      <CardContent className="space-y-5">
        <SlugField
          id={`${uid}-slug`}
          type={type}
          value={draft.slug}
          title={draft.title}
          publishedSlug={publishedSlug}
          use={slugUse}
          onChange={(slug) => set("slug", slug)}
        />
        <FormField
          label="Excerpt"
          htmlFor={`${uid}-excerpt`}
          hint={
            <>
              One or two sentences for cards and link previews.{" "}
              <Counter value={draft.excerpt} max={LIMITS.excerpt} />
            </>
          }
        >
          <Textarea
            id={`${uid}-excerpt`}
            value={draft.excerpt}
            {...fieldState(`${uid}-excerpt`, draft.excerpt.length > LIMITS.excerpt)}
            rows={3}
            onChange={(event) => set("excerpt", event.target.value)}
          />
        </FormField>
        <ImageField
          label="Cover image"
          hint="Shown on cards and at the top of the page. 1600 × 900 works well."
          image={cover}
          onPick={onPickCover}
          onClear={() => set("coverAssetId", null)}
        />
        <div className="space-y-1.5">
          <Label>Authors</Label>
          <ChipPicker
            label="Authors"
            options={options.authors}
            value={draft.authorIds}
            onChange={(ids) => set("authorIds", ids)}
            max={10}
          />
          <p className="text-xs text-muted-foreground">The first one is the byline.</p>
        </div>
        <div className="space-y-1.5">
          <Label>Categories</Label>
          <ChipPicker
            label="Categories"
            options={options.categories}
            value={draft.categoryIds}
            onChange={(ids) => set("categoryIds", ids)}
            max={10}
          />
        </div>
        {categoryOptions.length > 1 && (
          <FormField
            label="Primary category"
            htmlFor={`${uid}-primary`}
            hint="Used in the breadcrumb and for related posts."
          >
            <NativeSelect
              id={`${uid}-primary`}
              value={draft.primaryCategoryId ?? ""}
              onChange={(event) => set("primaryCategoryId", event.target.value || null)}
              className="w-full"
            >
              <NativeSelectOption value="">First one</NativeSelectOption>
              {categoryOptions.map((option) => (
                <NativeSelectOption key={option.id} value={option.id}>
                  {option.label}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </FormField>
        )}
        <div className="space-y-1.5">
          <Label>Tags</Label>
          <ChipPicker
            label="Tags"
            options={tagOptions}
            value={draft.tagIds}
            onChange={(ids) => set("tagIds", ids)}
            max={30}
            onCreate={onCreateTag}
          />
        </div>
        <div className="space-y-1.5">
          <Label>Related posts</Label>
          <ChipPicker
            label="Related"
            options={options.related.filter((option) => option.id !== id)}
            value={draft.relatedIds}
            onChange={(ids) => set("relatedIds", ids)}
            max={10}
          />
          <p className="text-xs text-muted-foreground">
            Shown first under the post; the rest come from the same category and tags.
          </p>
        </div>
        <div className="space-y-1.5">
          <p className="text-sm font-medium">Linked from</p>
          <LinkedFromList contentId={id} />
        </div>
        <div className="space-y-3 border-t pt-4">
          <div className="flex items-center justify-between gap-3">
            <Label htmlFor={`${uid}-featured`}>Featured</Label>
            <Switch
              id={`${uid}-featured`}
              checked={draft.isFeatured}
              onCheckedChange={(checked) => set("isFeatured", checked)}
            />
          </div>
          <FormField
            label="Pin position"
            htmlFor={`${uid}-pin`}
            hint="Empty: not pinned. 1 shows first on the index page."
          >
            <Input
              id={`${uid}-pin`}
              type="number"
              min={1}
              max={999}
              value={draft.pinnedRank ?? ""}
              className="w-28"
              onChange={(event) => set("pinnedRank", wholeNumber(event.target.value, LIMITS.pinnedRank))}
            />
          </FormField>
          {type !== "challenge" && (
            <ReaderCommentsSwitch contentId={id} open={commentsOpen} onChange={onCommentsOpen} />
          )}
        </div>
      </CardContent>
    </Card>
  );
}
