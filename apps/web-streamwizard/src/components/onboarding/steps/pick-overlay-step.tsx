"use client";

import { AlertCircle, Check } from "lucide-react";
import { LoadingSpinner } from "@repo/ui";
import { CLIPS_TEMPLATE_SLUG, type StarterTemplate } from "@/lib/onboarding/setup-steps";

/** The id of the "use the overlay you already have" choice. */
export const EXISTING_OVERLAY_CHOICE = "existing";

type PickOverlayStepProps = {
  templates: StarterTemplate[] | null;
  existingName: string | null;
  hasClips: boolean;
  selected: string | null;
  onSelect: (choice: string) => void;
  errorMessage: string | null;
};

// Step two: the thing that ends up on stream. A template, not a blank canvas,
// so there is something to see in OBS a minute from now. The editor is there
// afterwards for whoever wants to move things around.
export function PickOverlayStep({
  templates,
  existingName,
  hasClips,
  selected,
  onSelect,
  errorMessage,
}: PickOverlayStepProps) {
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-2">
        <h2 className="text-xl font-semibold">Now, something for your stream.</h2>
        <p className="text-sm text-muted-foreground">
          Pick an overlay. It goes into OBS in the next step, and you can change every bit of it later.
        </p>
      </div>

      {templates === null && !errorMessage && (
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <span className="h-4 w-4 shrink-0">
            <LoadingSpinner />
          </span>
          Loading templates...
        </div>
      )}

      {errorMessage && (
        <div className="flex items-center gap-2 text-sm text-destructive">
          <AlertCircle className="h-4 w-4 shrink-0" />
          {errorMessage}
        </div>
      )}

      {templates && (
        <div role="radiogroup" aria-label="Overlay" className="grid gap-2">
          {existingName && (
            <Choice
              id={EXISTING_OVERLAY_CHOICE}
              name={`Use ${existingName}`}
              description="The overlay you already made. Straight to OBS with it."
              selected={selected}
              onSelect={onSelect}
            />
          )}
          {templates.map((template) => (
            <Choice
              key={template.slug}
              id={template.slug}
              name={template.name}
              description={
                template.slug === CLIPS_TEMPLATE_SLUG && hasClips
                  ? "Plays your own clips on a loop. Ready the second it loads."
                  : (template.description ?? "")
              }
              badge={template.slug === CLIPS_TEMPLATE_SLUG && hasClips ? "Your clips" : undefined}
              selected={selected}
              onSelect={onSelect}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function Choice({
  id,
  name,
  description,
  badge,
  selected,
  onSelect,
}: {
  id: string;
  name: string;
  description: string;
  badge?: string;
  selected: string | null;
  onSelect: (choice: string) => void;
}) {
  const active = selected === id;
  return (
    <button
      type="button"
      role="radio"
      aria-checked={active}
      onClick={() => onSelect(id)}
      className={`flex items-start gap-3 rounded-xl border p-3 text-left transition-colors ${
        active ? "border-primary bg-primary/10" : "border-white/[0.08] bg-white/[0.02] hover:border-white/20"
      }`}
    >
      <span
        className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${
          active ? "border-primary bg-primary text-primary-foreground" : "border-muted-foreground/40"
        }`}
      >
        {active && <Check className="h-3 w-3" />}
      </span>
      <span className="flex flex-col gap-0.5">
        <span className="flex items-center gap-2 text-sm font-medium">
          {name}
          {badge && (
            <span className="rounded-full bg-purple-500/15 px-2 py-0.5 text-[10px] font-semibold text-purple-300">
              {badge}
            </span>
          )}
        </span>
        <span className="text-xs text-muted-foreground">{description}</span>
      </span>
    </button>
  );
}
