import { loadOverlaySceneByOverlayId } from "@/lib/overlay-loader";
import { overlayItemFromDbRow } from "@repo/ui/overlay";
import { GpsOverlayCanvas } from "@/components/overlay/gps-overlay-canvas";
import { LiveOverlayCanvas } from "@/components/overlay/live-overlay-canvas";
import { OverlayTelemetry } from "@/components/overlay/overlay-telemetry";
import { notFound } from "next/navigation";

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

    return (
      <div
        style={{
          width: "100vw",
          height: "100vh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: "#111",
          color: "#eee",
          fontFamily: "system-ui, sans-serif",
          padding: 24,
          textAlign: "center",
          boxSizing: "border-box",
        }}
      >
        <div>
          <p style={{ margin: 0, fontSize: 18 }}>
            Could not load this overlay ({result.code}).
          </p>
          <p style={{ marginTop: 12, opacity: 0.85, fontSize: 15 }}>
            {result.message}
          </p>
        </div>
      </div>
    );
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
  const items = result.items.map(overlayItemFromDbRow);
  if (renderMode === "gps") {
    return (
      <div style={{ minHeight: "100vh", background: "transparent" }}>
        {telemetry}
        <GpsOverlayCanvas scene={result.scene} items={items} liveStates={result.liveStates} />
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
      <LiveOverlayCanvas scene={result.scene} items={items} liveStates={result.liveStates} />
    </div>
  );
}
