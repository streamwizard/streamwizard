"use client";

import { useEffect, useRef, useState } from "react";
import type { OverlayItemLiveState } from "@repo/schemas/overlay-live";
import type { OverlayItem } from "@repo/ui/components/overlay/types/item";
import { IrlGeoProvider } from "@repo/ui/components/overlay/hooks/use-irl-geo-context";
import { LiveOverlayCanvas } from "@/components/overlay/live-overlay-canvas";
import type { OverlaySceneRow } from "@/types/overlays";

interface GeoPayload {
  latitude: number;
  longitude: number;
  altitude: number | null;
  speed: number | null;
  heading: number | null;
  accuracy: number;
  timestamp: number;
}

export function GpsOverlayCanvas({ scene, items, liveStates }: { scene: OverlaySceneRow; items: OverlayItem[]; liveStates: OverlayItemLiveState[] }) {
  const watchIdRef = useRef<number | null>(null);

  const [geo, setGeo] = useState<GeoPayload | null>(null);

  useEffect(() => {
    watchIdRef.current = navigator.geolocation.watchPosition(
      (pos) => {
        const payload: GeoPayload = {
          latitude: pos.coords.latitude,
          longitude: pos.coords.longitude,
          altitude: pos.coords.altitude,
          speed: pos.coords.speed,
          heading: pos.coords.heading,
          accuracy: pos.coords.accuracy,
          timestamp: pos.timestamp,
        };
        setGeo(payload);
      },
      (err) => console.warn("[geolocation]", err.message),
      { enableHighAccuracy: true, maximumAge: 0, timeout: 10_000 }
    );

    return () => {
      if (watchIdRef.current !== null)
        navigator.geolocation.clearWatch(watchIdRef.current);
    };
  }, []);

  return (
    <IrlGeoProvider geo={geo}>
      <LiveOverlayCanvas scene={scene} items={items} liveStates={liveStates} />
    </IrlGeoProvider>
  );
}
