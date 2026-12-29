"use client";

import { Fragment, useId, useMemo, useRef, useState } from "react";
import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
import { restrictToParentElement, restrictToVerticalAxis } from "@dnd-kit/modifiers";
import { SortableContext, sortableKeyboardCoordinates, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { ChevronDown, Eye, Pencil, Plus } from "lucide-react";
import {
  DEFAULT_MAX_ELEMENTS,
  addElement,
  applyTheme,
  bannersDiffer,
  copyToBanners,
  fillSamples,
  filledFields,
  insertElement,
  moveElement,
  removeElement,
  updateElement,
  validateMessage,
  type BannerElement,
  type BuiltMessage,
  type MessageElement,
} from "@repo/discord-message";
import { Button } from "../ui/button";
import { cn } from "../../lib/utils";
import { BannerPanel, type BannerTab } from "./banner/banner-panel";
import { DISCORD } from "./discord-styles";
import { elementName, placeOf } from "./element-name";
import { ElementShell } from "./element-shell";
import { InsertButton } from "./insert-button";
import { DiscordMessageFrame } from "./message-frame";
import { MessagePart } from "./message-part";
import { ButtonsPanel, type PickedButton } from "./panels/buttons-panel";
import { EmbedPanel } from "./panels/embed-panel";
import { FoldoutPanel } from "./panels/foldout-panel";
import { RoleMenuPanel } from "./panels/role-menu-panel";
import { SideColumn } from "./panels/side-column";
import { PresetMenu } from "./preset-menu";
import { ResetButton } from "./reset-button";
import { TemplateDialog } from "./template-dialog";
import { ViewButton } from "./view-button";
import { ThemePanel } from "./theme-panel";
import { UndoRow } from "./undo-row";
import type { BuilderPreset, ButtonChoices, MessageBuilderProps, PictureChoice } from "./types";

/** What was deleted last, and where it was. */
interface Removed {
  element: MessageElement;
  at: number;
}

/** The banner whose settings somebody opened. `focus` goes up each time the cursor should go in its text. */
interface OpenBanner {
  id: string;
  tab: BannerTab;
  focus: number;
}

/** `boxes`: there is a text block, which shows a dashed box for every part that is empty. */
const EditHint = ({ boxes }: { boxes: boolean }) => (
  <p className="min-w-0 flex-1 basis-56 text-sm text-muted-foreground">
    Click a part to change it.{boxes && " Dashed boxes are empty, so Discord doesn't show them."}
  </p>
);

/** Links and every action, what a builder offers when the app doesn't say. */
const DEFAULT_CHOICES: ButtonChoices = {};
/** Settings under a part, where there is no column next to the message for them. */
const PANEL_UNDER_PART = "mt-3 rounded-lg max-sm:-ml-12 max-sm:-mr-8 border bg-popover p-3 @4xl/builder:hidden";
const NO_PICTURES: readonly PictureChoice[] = [];

/**
 * Visual editor for a Discord message made of banners, embeds, fold-outs,
 * buttons and role dropdowns. Feature agnostic: it takes a message and reports every edit through
 * onChange. What it shows is what @repo/discord-message's planDiscordMessages
 * has the bot send.
 */
export function MessageBuilder({
  value,
  onChange: report,
  presets,
  variables,
  buttonChoices = DEFAULT_CHOICES,
  pictures = NO_PICTURES,
  themes,
  themePanel = true,
  bot,
  cause,
  templates,
  notes,
  onReset,
  onUploadImage,
  onPickImage,
  onLockedClick,
  singleEmbed = false,
  emptyText,
  maxElements = DEFAULT_MAX_ELEMENTS,
  disabled: locked = false,
}: MessageBuilderProps) {
  const [preview, setPreview] = useState(false);
  /** The parts can't be changed in the preview either. */
  const disabled = locked || preview;
  const [menuOpen, setMenuOpen] = useState(false);
  const [removed, setRemoved] = useState<Removed | null>(null);
  /** The whole message from before a template took its place. */
  const [replaced, setReplaced] = useState<BuiltMessage | null>(null);
  /** The part somebody clicked last: the column next to the message is about that one. */
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [open, setOpen] = useState<OpenBanner | null>(null);
  const [pickedButton, setPickedButton] = useState<PickedButton | null>(null);
  const [fieldId, setFieldId] = useState<string | null>(null);
  const side = useRef<HTMLDivElement>(null);
  const menuId = useId();
  // Without a fixed id dnd-kit numbers its aria-describedby per render, which differs between server and client.
  const dndId = useId();
  const sensors = useSensors(
    // A few pixels of slack, so a click on the handle isn't a drag.
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const issues = useMemo(
    () => validateMessage(value, { maxElements, singleEmbed, allowedVariables: variables.map((v) => v.key) }),
    [value, maxElements, singleEmbed, variables],
  );
  // A banner fills in its own words.
  const filled = useMemo(() => (preview ? fillSamples(value, variables).elements.map((el) => (el.type === "embed" ? { ...el, fields: filledFields(el.fields) } : el)) : null), [preview, value, variables]);
  const shown = value.elements.map((element, i) => (element.type === "banner" ? element : (filled?.[i] ?? element)));
  const messageIssues = issues.filter((issue) => issue.elementId === null && !(emptyText !== undefined && issue.code === "no_elements"));

  const theme = themes.find((t) => t.id === value.themeId) ?? themes[0];
  const banners = value.elements.filter((element): element is BannerElement => element.type === "banner");
  const bannerPreset = presets.find((preset) => preset.draft.type === "banner" && !preset.locked);
  const hasBanners = banners.length > 0 || presets.some((p) => p.draft.type === "banner");
  const showThemes = themePanel && !singleEmbed && hasBanners && themes.length > 1;
  const full = value.elements.length >= maxElements;
  const hasSide = !singleEmbed && (value.elements.length > 0 || bannerPreset !== undefined);
  /** The one in the column next to the message, which is never empty. */
  const selected = value.elements.find(({ id }) => id === selectedId) ?? banners[0] ?? value.elements[0];

  // Undo is for the last thing somebody did, so any other change ends it.
  const onChange = (next: BuiltMessage) => {
    setRemoved(null);
    setReplaced(null);
    report(next);
  };
  const onTemplate = (next: BuiltMessage) => {
    onChange(next);
    setPreview(false);
    setReplaced(value);
  };
  const onDelete = (element: MessageElement, at: number) => {
    onChange(removeElement(value, element.id));
    setRemoved({ element, at });
  };
  const removedRow = removed && !full && (
    <UndoRow text={`Deleted: ${elementName(removed.element)}`} onUndo={() => onChange(insertElement(value, removed.element, removed.at))} />
  );

  const add = (preset: BuilderPreset, at?: number) => {
    const next = addElement(value, preset.draft, at);
    onChange(next);
    const added = next.elements.find(({ id }) => !value.elements.some((element) => element.id === id));
    if (added) setSelectedId(added.id);
    if (added?.type === "banner") setOpen({ id: added.id, tab: "text", focus: 0 });
  };

  const select = (id: string) => {
    if (disabled || id === selected?.id) return;
    setSelectedId(id);
    // Its panel opens again now, and only a click on the banner puts the cursor in there.
    setOpen((banner) => banner && { ...banner, focus: 0 });
    setPickedButton(null);
    setFieldId(null);
  };

  const bannerPanel = (banner: BannerElement, more: Pick<React.ComponentProps<typeof BannerPanel>, "onDone" | "className">) => (
    <BannerPanel
      key={banner.id}
      banner={banner}
      themeId={value.themeId}
      imageUrl={banner.image?.url ?? theme?.imageUrl}
      place={placeOf(value, banner)}
      variables={variables}
      pictures={pictures}
      tab={open?.id === banner.id ? open.tab : "text"}
      onTab={(tab) => setOpen({ id: banner.id, tab, focus: 0 })}
      focus={open?.id === banner.id ? open.focus : 0}
      disabled={disabled}
      onChange={(patch) => onChange(updateElement(value, banner.id, patch))}
      copyLook={(looks) => (bannersDiffer(value, banner, looks) ? () => onChange(copyToBanners(value, banner, looks)) : undefined)}
      onUploadImage={onUploadImage}
      onPickImage={onPickImage}
      {...more}
    />
  );
  const bannerEditing = (element: MessageElement) => ({
    onEdit: () => setOpen({ id: element.id, tab: "text", focus: (open?.focus ?? 0) + 1 }),
    panel:
      element.type === "banner" && element.id === open?.id && !preview
        ? bannerPanel(element, { onDone: () => setOpen(null), className: PANEL_UNDER_PART })
        : null,
  });

  const pickButton = (id: string) => setPickedButton((last) => ({ id, focus: (last?.focus ?? 0) + 1 }));
  /** Whether the column next to the message has room, and so shows this button. */
  const editButton = (id: string): boolean => {
    if (!side.current?.offsetParent) return false;
    pickButton(id);
    return true;
  };

  const panelOf = (element: MessageElement, className?: string) => {
    const shared = { place: placeOf(value, element), disabled, onChange: (patch: Parameters<typeof updateElement>[2]) => onChange(updateElement(value, element.id, patch)) };
    switch (element.type) {
      case "banner":
        return bannerPanel(element, { className: "bg-card" });
      case "embed":
        return <EmbedPanel key={element.id} {...shared} embed={element} pictures={pictures} fieldId={fieldId} onPickField={setFieldId} onUploadImage={onUploadImage} onPickImage={onPickImage} />;
      case "buttons":
        return <ButtonsPanel key={element.id} {...shared} row={element} choices={buttonChoices} picked={pickedButton} onPick={pickButton} />;
      case "roles":
        return <RoleMenuPanel key={element.id} {...shared} menu={element} roles={buttonChoices.roles ?? []} className={className} />;
      case "foldout":
        return <FoldoutPanel key={element.id} {...shared} foldout={element} />;
    }
  };

  const presetMenu = (at: number | undefined, onAdded?: () => void) => (
    <PresetMenu
      variables={variables}
      pictures={pictures}
      presets={presets}
      theme={theme}
      onLockedClick={onLockedClick}
      onAdd={(preset: BuilderPreset) => {
        add(preset, at);
        onAdded?.();
      }}
    />
  );
  const insertAt = (at: number, side: "top" | "bottom", label: string) =>
    !singleEmbed &&
    !disabled &&
    !full && (
      <InsertButton side={side} label={label}>
        {(close) => presetMenu(at, close)}
      </InsertButton>
    );

  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (over && active.id !== over.id) onChange(moveElement(value, String(active.id), String(over.id)));
  };

  return (
    <div className="@container/builder">
      <div className="space-y-5">
        {showThemes && (
          <ThemePanel
            themes={themes}
            selectedId={value.themeId}
            disabled={locked}
            onLockedClick={onLockedClick}
            onSelect={({ id }) => onChange(applyTheme(value, id))}
          />
        )}
        <div className={cn("grid grid-cols-1", hasSide && "@4xl/builder:grid-cols-[minmax(0,1fr)_21rem] @4xl/builder:gap-5 @6xl/builder:grid-cols-[minmax(0,1fr)_25rem]")}>
          <div className="min-w-0 space-y-3">
            <div className="flex min-h-8 flex-wrap items-center justify-between gap-2">
              <div role="group" aria-label="View" className="flex rounded-lg bg-muted p-[3px]">
                <ViewButton picked={!preview} onClick={() => setPreview(false)}>
                  <Pencil /> Edit
                </ViewButton>
                <ViewButton picked={preview} onClick={() => setPreview(true)}>
                  <Eye /> Preview
                </ViewButton>
              </div>
              <div className="flex flex-wrap gap-1">
                {templates && <TemplateDialog templates={templates} themes={themes} variables={variables} pictures={pictures} disabled={locked} onPick={onTemplate} />}
                {onReset && (
                  <ResetButton
                    disabled={locked}
                    onReset={() => {
                      setRemoved(null);
                      setReplaced(null);
                      onReset();
                    }}
                  />
                )}
              </div>
            </div>

            <div className="group/builder" data-preview={preview || undefined}>
              <DiscordMessageFrame bot={bot} cause={cause}>
                <DndContext
                  id={dndId}
                  sensors={sensors}
                  collisionDetection={closestCenter}
                  modifiers={[restrictToVerticalAxis, restrictToParentElement]}
                  onDragEnd={onDragEnd}
                >
                  <SortableContext items={value.elements.map((el) => el.id)} strategy={verticalListSortingStrategy}>
                    <div className="space-y-2">
                      {replaced && <UndoRow text="Your old message was replaced." onUndo={() => onChange(replaced)} />}
                      {shown.map((element, i) => (
                        <Fragment key={element.id}>
                          {removed?.at === i && removedRow}
                          <ElementShell
                            id={element.id}
                            name={elementName(element)}
                            issues={issues.filter((issue) => issue.elementId === element.id)}
                            sortable={!singleEmbed}
                            disabled={disabled}
                            onDelete={() => onDelete(element, i)}
                            marked={hasSide && value.elements.length > 1 && element.id === selected?.id}
                            onSelect={() => select(element.id)}
                            className={element.type === "banner" ? "max-w-[545px] rounded-lg" : "max-w-[520px] rounded-[4px]"}
                            before={i === 0 && insertAt(0, "top", `Add above ${elementName(element)}`)}
                            after={insertAt(i + 1, "bottom", `Add below ${elementName(element)}`)}
                          >
                            <MessagePart
                              element={element}
                              message={value}
                              theme={theme}
                              variables={variables}
                              pictures={pictures}
                              buttonChoices={buttonChoices}
                              bannerEditing={bannerEditing(element)}
                              onEditButton={editButton}
                              menuPanel={element.type === "roles" && element.id === selectedId && !preview && panelOf(element, PANEL_UNDER_PART)}
                              fieldId={fieldId}
                              onPickField={setFieldId}
                              onUploadImage={onUploadImage}
                              onPickImage={onPickImage}
                              disabled={disabled}
                              onChange={onChange}
                            />
                          </ElementShell>
                        </Fragment>
                      ))}
                      {removed && removed.at >= value.elements.length && removedRow}
                    </div>
                  </SortableContext>
                </DndContext>

                {value.elements.length === 0 && (
                  <p className="py-6 text-sm" style={{ color: DISCORD.muted }}>
                    {emptyText ?? "Nothing here yet. Add a banner, an embed or buttons below."}
                  </p>
                )}
              </DiscordMessageFrame>
            </div>

            {messageIssues.length > 0 && (
              <ul className="space-y-0.5 text-sm text-destructive" aria-live="polite">
                {messageIssues.map((issue, i) => (
                  <li key={i}>{issue.message}</li>
                ))}
              </ul>
            )}

            {!singleEmbed && !preview && (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                  <Button
                    variant="outline"
                    disabled={disabled || full}
                    aria-expanded={menuOpen}
                    aria-controls={menuId}
                    onClick={() => setMenuOpen((open) => !open)}
                  >
                    <Plus />
                    Add element
                    <ChevronDown className={cn("transition-transform", menuOpen && "rotate-180")} />
                  </Button>
                  {value.elements.length > 0 && <EditHint boxes={value.elements.some(({ type }) => type === "embed")} />}
                </div>
                {full && <p className="text-xs text-muted-foreground">That&apos;s the limit of {maxElements} elements. Delete one to add another.</p>}
                <div id={menuId} hidden={!menuOpen || full}>
                  {menuOpen && presetMenu(undefined)}
                </div>
              </div>
            )}
            {singleEmbed && !preview && <EditHint boxes />}
            {notes}
          </div>
          {hasSide && (
            <SideColumn
              ref={side}
              panel={selected && panelOf(selected)}
              onAddBanner={bannerPreset && banners.length === 0 && !full ? () => add(bannerPreset, 0) : undefined}
              hidden={preview}
            />
          )}
        </div>
      </div>
    </div>
  );
}
