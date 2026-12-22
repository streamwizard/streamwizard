"use client";

import { useId } from "react";
import { Plus, Trash2 } from "lucide-react";
import {
  MAX_CHALLENGE_SETTINGS,
  MAX_CHALLENGE_TEXT_LENGTH,
  MAX_CHALLENGE_TOKEN_LENGTH,
  type ChallengeSetting,
} from "@repo/cms";
import { Badge } from "@repo/ui";
import {
  categoryGroups,
  categoryWarning,
  movedSetting,
  patchedRow,
  renamedCategory,
  settingWarning,
  withCategory,
  withSetting,
  withoutCategory,
  withoutRow,
  type CategoryGroup,
} from "@/lib/cms/challenge-rows";
import { EditButton } from "@/components/content/editor/lockable";
import { ConfirmButton } from "@/components/content/confirm-button";
import { DraftInput } from "./draft-field";
import { AddRowButton, RowControls, RowWarning, focusRow } from "./row-controls";

// The settings block's list, grouped like `/challenge set` groups it: each
// category with its settings under it, every field typed in place. Renaming a
// category renames it on all of its settings.

type SettingsChange = (settings: ChallengeSetting[]) => void;

const MONO = "font-mono text-xs md:text-xs";

function SettingRow({
  settings,
  index,
  group,
  onChange,
}: {
  settings: ChallengeSetting[];
  index: number;
  group: CategoryGroup;
  onChange: SettingsChange;
}) {
  const uid = useId();
  const row = settings[index]!;
  const position = group.indexes.indexOf(index);
  const label = row.name.trim() || `${position + 1} in ${group.category || "this category"}`;
  const warning = settingWarning(row);
  const warningId = warning ? `${uid}-warning` : undefined;
  const set = (patch: Partial<ChallengeSetting>) => onChange(patchedRow(settings, index, patch));
  return (
    <li data-row={index} className="space-y-1.5 px-3 py-2">
      <div className="flex items-start gap-2">
        <div className="grid min-w-0 flex-1 gap-2 sm:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
          <DraftInput
            data-field="name"
            value={row.name}
            onValueChange={(name) => set({ name })}
            maxLength={MAX_CHALLENGE_TOKEN_LENGTH}
            placeholder="play-seconds"
            aria-label={`Name of setting ${position + 1} in ${group.category || "this category"}`}
            aria-invalid={warning !== null}
            aria-describedby={warningId}
            className={MONO}
            spellCheck={false}
          />
          <DraftInput
            value={row.default}
            onValueChange={(value) => set({ default: value })}
            maxLength={MAX_CHALLENGE_TOKEN_LENGTH}
            placeholder="Default, e.g. 60"
            aria-label={`Default of setting ${label}`}
          />
          <DraftInput
            value={row.description}
            onValueChange={(description) => set({ description })}
            maxLength={MAX_CHALLENGE_TEXT_LENGTH}
            placeholder="What it changes"
            aria-label={`What setting ${label} changes`}
          />
          <DraftInput
            value={row.config_key}
            onValueChange={(config_key) => set({ config_key })}
            maxLength={MAX_CHALLENGE_TOKEN_LENGTH}
            placeholder="config.yml key, if any"
            aria-label={`config.yml key of setting ${label}`}
            className={MONO}
            spellCheck={false}
          />
        </div>
        <RowControls
          name={`setting ${label}`}
          canMoveUp={position > 0}
          canMoveDown={position < group.indexes.length - 1}
          onMove={(delta) => {
            const moved = movedSetting(settings, index, delta);
            onChange(moved.settings);
            return moved.index;
          }}
          onRemove={() => onChange(withoutRow(settings, index))}
        />
      </div>
      {warningId && <RowWarning id={warningId} text={warning} />}
    </li>
  );
}

function CategoryHeader({
  settings,
  group,
  onChange,
}: {
  settings: ChallengeSetting[];
  group: CategoryGroup;
  onChange: SettingsChange;
}) {
  const uid = useId();
  const { category } = group;
  const name = category || "without a name";
  const warning = categoryWarning(category);
  const count = group.indexes.length;
  const full = settings.length >= MAX_CHALLENGE_SETTINGS;
  return (
    <div className="space-y-1.5 border-b bg-muted/40 px-3 py-2">
      <div className="flex items-center gap-2">
        <DraftInput
          lazy
          data-category={category}
          value={category}
          onValueChange={(next) => onChange(renamedCategory(settings, category, next))}
          maxLength={MAX_CHALLENGE_TOKEN_LENGTH}
          placeholder="category"
          aria-label={`Name of category ${name}`}
          aria-invalid={warning !== null}
          aria-describedby={warning ? `${uid}-warning` : undefined}
          className={`${MONO} max-w-56 font-medium`}
          spellCheck={false}
        />
        <Badge variant="secondary" className="tabular-nums" aria-label={`${count} settings`}>
          {count}
        </Badge>
        <div className="ml-auto flex items-center gap-0.5">
          <EditButton
            type="button"
            size="sm"
            variant="ghost"
            disabled={full}
            title={full ? `Up to ${MAX_CHALLENGE_SETTINGS} settings.` : undefined}
            aria-label={`Add setting to ${name}`}
            onClick={(event) => {
              const added = withSetting(settings, category);
              onChange(added.settings);
              if (added.index !== null) focusRow(event.currentTarget, added.index, ['[data-field="name"]']);
            }}
          >
            <Plus aria-hidden />
            Add setting
          </EditButton>
          <ConfirmButton
            title={`Delete the ${name} category?`}
            description={`Its ${count === 1 ? "setting goes" : `${count} settings go`} too.`}
            confirmLabel="Delete"
            cancelLabel="Keep it"
            onConfirm={() => onChange(withoutCategory(settings, category))}
          >
            <EditButton
              type="button"
              size="icon-sm"
              variant="ghost"
              className="text-muted-foreground hover:text-destructive"
              aria-label={`Delete category ${name}`}
            >
              <Trash2 aria-hidden />
            </EditButton>
          </ConfirmButton>
        </div>
      </div>
      <RowWarning id={`${uid}-warning`} text={warning} />
    </div>
  );
}

export function SettingsEditor({
  settings,
  onChange,
}: {
  settings: ChallengeSetting[];
  onChange: SettingsChange;
}) {
  const groups = categoryGroups(settings);
  const full = settings.length >= MAX_CHALLENGE_SETTINGS;
  return (
    <div data-row-list className="space-y-3">
      {groups.length === 0 && (
        <p className="rounded-md border border-dashed px-4 py-3 text-center text-muted-foreground">
          No settings yet. Add a category, or import them from the README.
        </p>
      )}
      {groups.map((group) => (
        // Keyed by where the category starts, not its name, so renaming it
        // keeps the name field (and its focus) in place.
        <section key={group.indexes[0]} className="overflow-hidden rounded-md border bg-background">
          <CategoryHeader settings={settings} group={group} onChange={onChange} />
          <ul className="divide-y">
            {group.indexes.map((index) => (
              <SettingRow key={index} settings={settings} index={index} group={group} onChange={onChange} />
            ))}
          </ul>
        </section>
      ))}
      <AddRowButton
        label="Add category"
        disabled={full}
        disabledHint={`Up to ${MAX_CHALLENGE_SETTINGS} settings.`}
        onAdd={(button) => {
          const result = withCategory(settings);
          onChange(result.settings);
          if (result.index === null) return;
          const list = button.closest("[data-row-list]");
          requestAnimationFrame(() => {
            const input = list?.querySelector<HTMLInputElement>(`[data-category="${CSS.escape(result.category)}"]`);
            input?.focus();
            input?.select();
          });
        }}
      />
    </div>
  );
}
