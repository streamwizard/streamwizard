"use client";

import { useId, useRef, useState, type ComponentType, type ReactNode } from "react";
import { Button, Switch, cn } from "@repo/ui";
import { Check, Minus, Plus } from "lucide-react";
import { parseStepperDraft, settleStepperDraft } from "./stepper-draft";

/**
 * For a Switch on the switcher pages: the checked track in the foreground
 * colour. The theme's primary is too pale in light mode to see it on.
 */
export const SWITCH_ON = "data-[state=checked]:bg-foreground";

// Touch primitives for the deck and the switcher settings. Everything here is
// sized for a thumb: rows are >=56px and steppers replace number keyboards.

export function SettingSection({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <section className="space-y-2">
      <div className="px-1">
        <h2 className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{title}</h2>
        {description ? <p className="mt-1 text-xs text-muted-foreground">{description}</p> : null}
      </div>
      <div className="divide-y divide-border overflow-hidden rounded-2xl border bg-card">{children}</div>
    </section>
  );
}

/** A titled card for a settings page: heading and one line on top, rows below. */
export function SettingCard({
  title,
  description,
  top,
  children,
}: {
  title: string;
  description?: string;
  /** Content under the heading, before the rows. */
  top?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <section className="overflow-hidden rounded-xl border bg-card">
      <div className="space-y-3 px-4 py-4">
        <div>
          <h2 className="text-base font-medium">{title}</h2>
          {description ? <p className="text-sm text-muted-foreground">{description}</p> : null}
        </div>
        {top}
      </div>
      {children ? <div className="divide-y divide-border border-t">{children}</div> : null}
    </section>
  );
}

/** Label + description on the left, whatever control you pass on the right. */
export function SettingRow({
  label,
  description,
  error,
  errorId,
  stacked,
  children,
  className,
}: {
  label: ReactNode;
  description?: ReactNode;
  error?: string | null;
  /** id of the error text, for the control's aria-describedby. */
  errorId?: string;
  /** In a narrow row the control goes below the text, full width. Follows the row's own width, not the screen's. */
  stacked?: boolean;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("min-h-14 px-4 py-3", stacked && "@container", className)}>
      <div
        className={cn(
          "flex justify-between gap-4",
          stacked ? "flex-col gap-3 @md:flex-row @md:items-center" : "items-center",
        )}
      >
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium">{label}</p>
          {description ? <p className="mt-0.5 text-xs text-muted-foreground">{description}</p> : null}
        </div>
        {children ? <div className={stacked ? "w-full @md:w-auto @md:shrink-0" : "shrink-0"}>{children}</div> : null}
      </div>
      {error ? (
        <p id={errorId} className="mt-1.5 text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export function SwitchRow({
  label,
  description,
  checked,
  onCheckedChange,
  disabled,
}: {
  label: string;
  description?: string;
  checked: boolean;
  onCheckedChange: (next: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <SettingRow label={label} description={description}>
      <Switch checked={checked} onCheckedChange={onCheckedChange} disabled={disabled} aria-label={label} />
    </SettingRow>
  );
}

/**
 * Numeric setting with +/- buttons. The readout stays typable for big jumps:
 * the text is a local draft, only a valid in-range number reaches onChange,
 * and a blur clamps and reports only a real change.
 */
export function StepperRow({
  label,
  description,
  unit,
  value,
  min,
  max,
  step = 1,
  disabled,
  showUnit,
  offAt,
  error,
  large,
  onChange,
}: {
  label: string;
  description?: string;
  unit?: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  disabled?: boolean;
  /** Show the unit after the value. */
  showUnit?: boolean;
  /** The value that turns the setting off; shown as "Off". */
  offAt?: number;
  error?: string | null;
  /** A bigger number, for the one setting a page is about. */
  large?: boolean;
  onChange: (next: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const errorId = useId();
  const clamp = (next: number) => Math.min(max, Math.max(min, next));
  const stepTo = (next: number) => {
    setDraft(null);
    onChange(clamp(next));
  };
  const suffix = offAt !== undefined && value === offAt ? "Off" : showUnit ? unit : undefined;
  const whole = Number.isInteger(step);
  return (
    <SettingRow label={label} description={description} error={error} errorId={errorId} stacked={large}>
      <div className="flex w-full items-center gap-1">
        <Button
          type="button"
          variant="outline"
          size="icon"
          className="h-11 w-11 rounded-xl"
          disabled={disabled || value <= min}
          onClick={() => stepTo(value - step)}
          aria-label={`Decrease ${label}`}
        >
          <Minus className="h-4 w-4" />
        </Button>
        <input
          type="text"
          onFocus={(e) => e.target.select()}
          inputMode={whole ? "numeric" : "decimal"}
          pattern={whole ? "[0-9]*" : undefined}
          value={draft ?? String(value)}
          disabled={disabled}
          onChange={(event) => {
            const text = event.target.value;
            setDraft(text);
            const next = parseStepperDraft(text, min, max, step);
            if (next !== null && next !== value) onChange(next);
          }}
          onBlur={() => {
            if (draft === null) return;
            const next = settleStepperDraft(draft, value, min, max, step);
            setDraft(null);
            if (next !== value) onChange(next);
          }}
          aria-label={unit ? `${label} in ${unit}` : label}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          className={cn(
            "h-11 rounded-xl border bg-background text-center tabular-nums outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-50",
            large ? "min-w-0 flex-1 text-lg font-medium @md:w-20 @md:flex-none" : "w-16 text-sm",
          )}
        />
        <Button
          type="button"
          variant="outline"
          size="icon"
          className="h-11 w-11 rounded-xl"
          disabled={disabled || value >= max}
          onClick={() => stepTo(value + step)}
          aria-label={`Increase ${label}`}
        >
          <Plus className="h-4 w-4" />
        </Button>
        {suffix ? <span className="w-14 text-xs text-muted-foreground">{suffix}</span> : null}
      </div>
    </SettingRow>
  );
}

/**
 * Choice cards with radio semantics: one tab stop, arrow keys, Home and End
 * move and select. `value` null selects none. Clicking the selected card calls
 * onChange too.
 */
export function ChoiceCards<T extends string>({
  value,
  options,
  disabled,
  label,
  className,
  stacked,
  onChange,
}: {
  value: T | null;
  options: { value: T; title: string; blurb: string; icon?: ComponentType<{ className?: string }> }[];
  disabled?: boolean;
  label?: string;
  className?: string;
  /** Icon above the text, centred. The check always sits in the corner. */
  stacked?: boolean;
  onChange: (next: T) => void;
}) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const tabStop = Math.max(
    0,
    options.findIndex((o) => o.value === value),
  );
  const onKeyDown = (index: number, key: string) => {
    const last = options.length - 1;
    const moves: Record<string, number> = {
      ArrowDown: (index + 1) % options.length,
      ArrowRight: (index + 1) % options.length,
      ArrowUp: (index + last) % options.length,
      ArrowLeft: (index + last) % options.length,
      Home: 0,
      End: last,
    };
    const next = moves[key];
    if (next === undefined) return false;
    refs.current[next]?.focus();
    onChange(options[next]!.value);
    return true;
  };
  return (
    <div role="radiogroup" aria-label={label} className={cn("space-y-2 p-3", className)}>
      {options.map((option, index) => {
        const isSelected = option.value === value;
        const Icon = option.icon;
        return (
          <button
            key={option.value}
            ref={(el) => {
              refs.current[index] = el;
            }}
            type="button"
            role="radio"
            aria-checked={isSelected}
            tabIndex={index === tabStop ? 0 : -1}
            disabled={disabled}
            onClick={() => onChange(option.value)}
            onKeyDown={(event) => {
              if (onKeyDown(index, event.key)) event.preventDefault();
            }}
            className={cn(
              "@container relative w-full rounded-xl border p-3 text-left transition-colors outline-none active:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-50",
              stacked ? "px-6" : "pr-8",
              isSelected && "border-foreground bg-muted",
            )}
          >
            {/* A narrow card puts the icon above the text, so the text keeps its width. */}
            <span
              className={cn(
                "flex flex-col gap-1.5",
                stacked ? "items-center text-center" : "@[8rem]:flex-row @[8rem]:items-start @[8rem]:gap-3",
              )}
            >
              {Icon ? (
                <Icon className={cn("shrink-0", stacked ? "h-6 w-6" : "h-5 w-5 @[8rem]:mt-0.5")} aria-hidden />
              ) : null}
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium">{option.title}</span>
                <span className={cn("mt-0.5 block text-xs", isSelected ? "text-foreground" : "text-muted-foreground")}>
                  {option.blurb}
                </span>
              </span>
            </span>
            {isSelected ? <Check className="absolute top-2 right-2 h-4 w-4" aria-hidden /> : null}
          </button>
        );
      })}
    </div>
  );
}
