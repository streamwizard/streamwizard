import { CONTENT_TYPES } from "@repo/cms";
import { Card, CardContent, Label, NativeSelectOption } from "@repo/ui";
import { useId } from "react";
import { LIMITS, wholeNumber, type ContentType } from "@/lib/cms/draft";
import type { SlugUse } from "@repo/cms/publish/slug-use";
import { FormField, fieldState } from "../../form-field";
import { useFields } from "../checks/field-checks";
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
  const field = useFields();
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
          {...field("excerpt")}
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
            {...fieldState(`${uid}-excerpt`, draft.excerpt.length > LIMITS.excerpt || field("excerpt").error !== null)}
            rows={3}
            onChange={(event) => set("excerpt", event.target.value)}
          />
        </FormField>
        <ImageField
          {...field("coverAssetId")}
          id={`${uid}-cover`}
          hint="Shown on cards and at the top of the page. 1600 × 900 works well."
          image={cover}
          onPick={onPickCover}
          onClear={() => set("coverAssetId", null)}
        />
        <FormField
          {...field("authorIds")}
          id={`${uid}-authors`}
          hint="The first one is the byline."
        >
          <ChipPicker
            label={field("authorIds").label}
            options={options.authors}
            value={draft.authorIds}
            onChange={(ids) => set("authorIds", ids)}
            max={10}
            describedBy={`${uid}-authors-hint ${uid}-authors-error`}
          />
        </FormField>
        <FormField {...field("categoryIds")} id={`${uid}-categories`}>
          <ChipPicker
            label={field("categoryIds").label}
            options={options.categories}
            value={draft.categoryIds}
            onChange={(ids) => set("categoryIds", ids)}
            max={10}
            describedBy={`${uid}-categories-hint ${uid}-categories-error`}
          />
        </FormField>
        {categoryOptions.length > 1 && (
          <FormField
            {...field("primaryCategoryId")}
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
        <FormField {...field("tagIds")} id={`${uid}-tags`}>
          <ChipPicker
            label={field("tagIds").label}
            options={tagOptions}
            value={draft.tagIds}
            onChange={(ids) => set("tagIds", ids)}
            max={30}
            onCreate={onCreateTag}
            describedBy={`${uid}-tags-hint ${uid}-tags-error`}
          />
        </FormField>
        <FormField
          {...field("relatedIds")}
          id={`${uid}-related`}
          hint="Shown first under the post; the rest come from the same category and tags."
        >
          <ChipPicker
            label={field("relatedIds").label}
            options={options.related.filter((option) => option.id !== id)}
            value={draft.relatedIds}
            onChange={(ids) => set("relatedIds", ids)}
            max={10}
            describedBy={`${uid}-related-hint ${uid}-related-error`}
          />
        </FormField>
        <div className="space-y-1.5">
          <p className="text-sm font-medium">Linked from</p>
          <LinkedFromList contentId={id} />
        </div>
        <div className="space-y-3 border-t pt-4">
          <div className="flex items-center justify-between gap-3">
            <Label htmlFor={`${uid}-featured`}>{field("isFeatured").label}</Label>
            <Switch
              id={`${uid}-featured`}
              checked={draft.isFeatured}
              onCheckedChange={(checked) => set("isFeatured", checked)}
            />
          </div>
          <FormField
            {...field("pinnedRank")}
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
          {CONTENT_TYPES[type].hasReaderComments && (
            <ReaderCommentsSwitch contentId={id} open={commentsOpen} onChange={onCommentsOpen} />
          )}
        </div>
      </CardContent>
    </Card>
  );
}
