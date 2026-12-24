import { describe, expect, it } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { TooltipProvider } from "@repo/ui";
import { ALERT_PRESENTATION_KEYS, createDefaultAlertVariantConfig } from "@repo/ui/overlay";
import { AlertPresentationFields } from "./alert-presentation-fields";

describe("the fields of an alert", () => {
  it("show every setting an alert has", () => {
    const shown = new Set<string>();
    const settings = {
      ...createDefaultAlertVariantConfig("cheer"),
      mediaUrl: "https://cdn.example/a.webm",
      mediaKind: "video" as const,
      soundUrl: "https://cdn.example/a.mp3",
      textAnimationIn: "fade_in" as const,
      textAnimationOut: "fade_out" as const,
    };
    const value = new Proxy(settings, {
      get(target, key, receiver) {
        shown.add(String(key));
        return Reflect.get(target, key, receiver);
      },
    });

    renderToStaticMarkup(
      <TooltipProvider>
        <AlertPresentationFields
          event="cheer"
          value={value}
          masterVolume={1}
          openGroups={{
            text: true,
            typography: true,
            media: true,
            timing: true,
            animation: true,
            textAnimation: true,
            css: true,
          }}
          onOpenGroupChange={() => {}}
          onPatch={() => {}}
        />
      </TooltipProvider>
    );

    expect(ALERT_PRESENTATION_KEYS.filter((key) => !shown.has(key))).toEqual([]);
  });
});
