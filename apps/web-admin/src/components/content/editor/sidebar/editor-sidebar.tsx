"use client";

import { memo, useState, type RefObject } from "react";
import { Check, ChevronRight, CircleAlert } from "lucide-react";
import { CONTENT_TYPES } from "@repo/cms";
import { Badge, Card, CardContent, Tabs, TabsContent, TabsList, TabsTrigger } from "@repo/ui";
import type { ContentType, DraftDetails } from "@/lib/cms/draft";
import type { CmsMediaItem } from "@/lib/cms/media/media-items";
import type { PostStats } from "@/lib/cms/post-stats";
import type { SlugUse } from "@repo/cms/publish/slug-use";
import { cn } from "@/lib/utils";
import { DRAFT_FIELDS } from "@repo/cms/draft/fields";
import { ImagePickerDialog } from "../../image-picker-dialog";
import { useCheckJump, useSidebarTab } from "../checks/check-jumps";
import type { PickerOption } from "../chip-picker";
import type { ContentEditorProps, EditorImage } from "../content-editor";
import { useOverview } from "../draft-overview";
import { EditorOutline } from "../editor-outline";
import { useLocked } from "../lockable";
import { PerformanceTab } from "../performance-tab";
import { ReadinessList } from "../readiness-list";
import { DetailsTab } from "./details-tab";
import { GuideTab } from "./guide-tab";
import { SeoTab } from "./seo-tab";

export interface DetailsProps {
  draft: DraftDetails;
  set: <K extends keyof DraftDetails>(key: K, value: DraftDetails[K]) => void;
}

interface EditorSidebarProps extends DetailsProps {
  id: string;
  type: ContentType;
  publishedSlug: string | null;
  /** It is or was on the site, so it can have numbers. */
  wasPublic: boolean;
  stats: PostStats | null;
  readerCommentsOpen: boolean | null;
  slugUse: SlugUse | null;
  options: ContentEditorProps["options"];
  tagOptions: PickerOption[];
  onCreateTag: (name: string) => Promise<PickerOption | null>;
  cover: EditorImage | null;
  og: EditorImage | null;
  /** An image was picked: what it looks like, before its id goes on the draft. */
  onImage: (asset: CmsMediaItem) => void;
  /** The writing column, where the outline finds its headings. */
  writing: RefObject<HTMLElement | null>;
  onUnfold: (sectionId: string) => void;
  /** The preview has its place on wide screens. */
  hidden: boolean;
}

/** Something on this tab has to be fixed before the post can go live. */
function FixDot() {
  return (
    <>
      <span className="size-1.5 shrink-0 rounded-full bg-destructive" aria-hidden />
      <span className="sr-only">, needs fixing</span>
    </>
  );
}

/**
 * Everything next to the text: outline, details and checks. Memoised, so
 * writing only renders it when the outline or the checks change. Keep every
 * prop the same between renders.
 */
export const EditorSidebar = memo(function EditorSidebar({
  id,
  type,
  draft,
  set,
  publishedSlug,
  wasPublic,
  stats,
  readerCommentsOpen,
  slugUse,
  options,
  tagOptions,
  onCreateTag,
  cover,
  og,
  onImage,
  writing,
  onUnfold,
  hidden,
}: EditorSidebarProps) {
  const { toc, minutes, readiness } = useOverview();
  const locked = useLocked();
  const { hasSections, badge } = CONTENT_TYPES[type];
  const { tab, setTab } = useSidebarTab();
  const jump = useCheckJump();
  const [picker, setPicker] = useState<"cover" | "og" | null>(null);
  const [commentsOpen, setCommentsOpen] = useState(readerCommentsOpen);
  const errors = readiness.filter((item) => item.severity === "error");
  const warnings = readiness.filter((item) => item.severity === "warning");

  const toFix = new Set(errors.map(({ place }) => place?.kind === "field" && DRAFT_FIELDS[place.field].tab));

  const openTab = (next: string) => {
    // A field that goes with its tab wouldn't notice that it was left.
    document.querySelector<HTMLElement>("[data-check-field] :focus")?.blur();
    setTab(next);
  };

  const pickImage = (asset: CmsMediaItem) => {
    onImage(asset);
    if (picker === "cover") set("coverAssetId", asset.id);
    if (picker === "og") set("ogAssetId", asset.id);
  };

  return (
    <aside
      className={cn(
        "min-w-0 space-y-3 xl:sticky xl:top-[4.5rem] xl:max-h-[calc(100dvh-5.5rem)] xl:self-start xl:overflow-y-auto xl:overscroll-contain xl:pb-4",
        hidden && "xl:hidden",
      )}
    >
      <button
        type="button"
        onClick={() => setTab("checks")}
        className="flex w-full items-center gap-2 rounded-lg border px-3 py-2.5 text-left text-sm transition-colors hover:bg-muted/60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      >
        {errors.length > 0 ? (
          <CircleAlert className="size-4 shrink-0 text-destructive" aria-hidden />
        ) : (
          <Check className="size-4 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden />
        )}
        <span className="flex-1">
          {errors.length > 0
            ? `${errors.length} ${errors.length === 1 ? "thing" : "things"} to fix before it can go live`
            : "Ready to publish"}
          {warnings.length > 0 && (
            <span className="text-muted-foreground"> · {warnings.length} worth a look</span>
          )}
        </span>
        <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      </button>
      <Tabs value={tab} onValueChange={openTab}>
        {/* With Performance the tabs no longer fit on one line. */}
        <TabsList className={cn("w-full", wasPublic && "h-auto! flex-wrap [&>button]:h-8")}>
          <TabsTrigger value="outline">Outline</TabsTrigger>
          <TabsTrigger value="details">
            Details
            {toFix.has("details") && <FixDot />}
          </TabsTrigger>
          <TabsTrigger value="seo">
            SEO
            {toFix.has("seo") && <FixDot />}
          </TabsTrigger>
          {hasSections && (
            <TabsTrigger value="guide">
              {badge}
              {toFix.has("guide") && <FixDot />}
            </TabsTrigger>
          )}
          <TabsTrigger value="checks">
            Checks
            {errors.length > 0 && (
              <Badge variant="destructive" className="ml-1 px-1.5 text-[10px] tabular-nums">
                {errors.length}
              </Badge>
            )}
          </TabsTrigger>
          {wasPublic && <TabsTrigger value="performance">Performance</TabsTrigger>}
        </TabsList>

        <TabsContent value="outline">
          <Card>
            <CardContent>
              <EditorOutline entries={toc} root={writing} onUnfold={onUnfold} />
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="details">
          <DetailsTab
            id={id}
            type={type}
            draft={draft}
            set={set}
            publishedSlug={publishedSlug}
            slugUse={slugUse}
            options={options}
            tagOptions={tagOptions}
            onCreateTag={onCreateTag}
            cover={cover}
            onPickCover={() => setPicker("cover")}
            commentsOpen={commentsOpen}
            onCommentsOpen={setCommentsOpen}
          />
        </TabsContent>

        <TabsContent value="seo">
          <SeoTab type={type} draft={draft} set={set} og={og} onPickOg={() => setPicker("og")} />
        </TabsContent>

        {hasSections && (
          <TabsContent value="guide">
            <GuideTab draft={draft} set={set} minutes={minutes} />
          </TabsContent>
        )}

        <TabsContent value="checks">
          <Card>
            <CardContent className="space-y-4 text-sm">
              {readiness.length === 0 ? (
                <p className="flex items-center gap-2 text-emerald-700 dark:text-emerald-400">
                  <Check className="size-4" aria-hidden />
                  Ready to publish.
                </p>
              ) : (
                <>
                  {errors.length > 0 && (
                    <div className="space-y-2">
                      <p className="font-medium">Before it can go live</p>
                      <ReadinessList items={errors} onJump={jump} />
                    </div>
                  )}
                  {warnings.length > 0 && (
                    <div className="space-y-2">
                      <p className="font-medium">Worth a look</p>
                      <ReadinessList items={warnings} onJump={jump} />
                    </div>
                  )}
                </>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {wasPublic && (
          <TabsContent value="performance">
            <Card>
              <CardContent className="space-y-4 text-sm">
                <PerformanceTab stats={stats} />
              </CardContent>
            </Card>
          </TabsContent>
        )}
      </Tabs>
      <ImagePickerDialog
        open={picker !== null && !locked}
        onOpenChange={(open) => !open && setPicker(null)}
        purpose="content"
        defaultAlt={draft.title}
        onPick={pickImage}
      />
    </aside>
  );
});
