import { loadOverlaySceneByOverlayId } from "@/lib/overlay-loader";
import { OverlaySceneCanvas, overlayItemFromDbRow } from "@repo/ui/overlay";
import { ClipsWidgetContainer } from "@/components/overlay/widgets/clips-widget-container";
import { CustomWidgetContainer } from "@/components/overlay/widgets/custom-widget-container";
import { GpsOverlayCanvas } from "@/components/overlay/gps-overlay-canvas";
import { OverlayReload } from "@/components/overlay/overlay-reload";
import { OverlayTelemetry } from "@/components/overlay/overlay-telemetry";
import { notFound } from "next/navigation";

const OVERLAY_WIDGETS = [
  { id: "clips_widget", Component: ClipsWidgetContainer },
  { id: "custom_widget", Component: CustomWidgetContainer },
];

export default async function OverlayByIdPage({
  params,
}: {
  params: Promise<{ overlayId: string }>;
}) {
  const { overlayId } = await params;

  const result = await loadOverlaySceneByOverlayId(overlayId);

  if (!result.ok) {
    if (
      result.code === "SCENE_NOT_FOUND" ||
      result.code === "MISSING_LOOKUP"
    ) {
      notFound();
    }

    return <OverlayReload />;
  }

  // GPS overlays collect GPS on-device and feed it directly to IRL widgets.
  const renderMode = (result.scene as Record<string, unknown>).render_mode;
  const telemetry = (
    <OverlayTelemetry
      token={result.scene.subscriber_token}
      renderMode={typeof renderMode === "string" ? renderMode : "unknown"}
      widgetTypes={[...new Set(result.items.map((item) => item.type))]}
      widgetCount={result.items.length}
    />
  );
  if (renderMode === "gps") {
    return (
      <div style={{ minHeight: "100vh", background: "transparent" }}>
        {telemetry}
        <GpsOverlayCanvas scene={result.scene} items={result.items} />
      </div>
    );
  }

  return (
    <div
      style={{
        minHeight: "100vh",
        background: "transparent",
        display: "flex",
        alignItems: "flex-start",
        justifyContent: "flex-start",
      }}
    >
      {telemetry}
      <OverlaySceneCanvas
        scene={result.scene}
        items={result.items.map(overlayItemFromDbRow)}
        widgets={OVERLAY_WIDGETS}
      />
    </div>
  );
}
