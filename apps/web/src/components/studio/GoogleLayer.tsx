"use client";

import type { MapFeature } from "@trip/protocol";
import { APIProvider, Map, useMap } from "@vis.gl/react-google-maps";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { featureSignature, focusPoints, layoutLabels, pathsOf, pinsOf } from "@/lib/map";
import type { Highlight } from "./context";
import { MapPinView } from "./MapPin";

const LIGHT: google.maps.MapTypeStyle[] = [
  { elementType: "geometry", stylers: [{ color: "#ece5d6" }] },
  { elementType: "labels.icon", stylers: [{ visibility: "off" }] },
  { elementType: "labels.text.fill", stylers: [{ color: "#6b6558" }] },
  { elementType: "labels.text.stroke", stylers: [{ color: "#f4efe5" }, { weight: 3 }] },
  { featureType: "administrative", elementType: "geometry.stroke", stylers: [{ color: "#c9bfa9" }] },
  { featureType: "administrative.land_parcel", stylers: [{ visibility: "off" }] },
  { featureType: "administrative.neighborhood", stylers: [{ visibility: "off" }] },
  { featureType: "poi", stylers: [{ visibility: "off" }] },
  { featureType: "poi.park", elementType: "geometry", stylers: [{ visibility: "on" }, { color: "#dde3c6" }] },
  { featureType: "landscape.natural", elementType: "geometry", stylers: [{ color: "#e7e1cf" }] },
  { featureType: "road", elementType: "geometry", stylers: [{ color: "#fbf7ee" }] },
  { featureType: "road", elementType: "geometry.stroke", stylers: [{ color: "#dcd3bf" }] },
  { featureType: "road.highway", elementType: "geometry", stylers: [{ color: "#f4e4c4" }] },
  { featureType: "road", elementType: "labels", stylers: [{ visibility: "simplified" }] },
  { featureType: "road.local", elementType: "labels", stylers: [{ visibility: "off" }] },
  { featureType: "transit", stylers: [{ visibility: "off" }] },
  { featureType: "water", elementType: "geometry", stylers: [{ color: "#bcd8d4" }] },
  { featureType: "water", elementType: "labels.text.fill", stylers: [{ color: "#5d8a86" }] },
];

const DARK: google.maps.MapTypeStyle[] = [
  { elementType: "geometry", stylers: [{ color: "#1d1b18" }] },
  { elementType: "labels.icon", stylers: [{ visibility: "off" }] },
  { elementType: "labels.text.fill", stylers: [{ color: "#9a9282" }] },
  { elementType: "labels.text.stroke", stylers: [{ color: "#121110" }, { weight: 3 }] },
  { featureType: "administrative", elementType: "geometry.stroke", stylers: [{ color: "#3a362f" }] },
  { featureType: "administrative.land_parcel", stylers: [{ visibility: "off" }] },
  { featureType: "administrative.neighborhood", stylers: [{ visibility: "off" }] },
  { featureType: "poi", stylers: [{ visibility: "off" }] },
  { featureType: "poi.park", elementType: "geometry", stylers: [{ visibility: "on" }, { color: "#1f2a1f" }] },
  { featureType: "landscape.natural", elementType: "geometry", stylers: [{ color: "#211f1b" }] },
  { featureType: "road", elementType: "geometry", stylers: [{ color: "#2c2924" }] },
  { featureType: "road", elementType: "geometry.stroke", stylers: [{ color: "#1a1815" }] },
  { featureType: "road.highway", elementType: "geometry", stylers: [{ color: "#3a332a" }] },
  { featureType: "road", elementType: "labels", stylers: [{ visibility: "simplified" }] },
  { featureType: "road.local", elementType: "labels", stylers: [{ visibility: "off" }] },
  { featureType: "transit", stylers: [{ visibility: "off" }] },
  { featureType: "water", elementType: "geometry", stylers: [{ color: "#10282b" }] },
  { featureType: "water", elementType: "labels.text.fill", stylers: [{ color: "#4d7f83" }] },
];

/**
 * The Maps script reports a refused key with console.error, and nothing else can be done about it than falling
 * back to the schematic map. That one message is passed on as a warning and turned into the fallback signal;
 * every other console.error is untouched.
 */
const authListeners = new Set<() => void>();
let filterInstalled = false;
function watchMapsAuthErrors(listener: () => void): () => void {
  authListeners.add(listener);
  if (!filterInstalled) {
    filterInstalled = true;
    const original = console.error.bind(console);
    console.error = (...args: unknown[]) => {
      if (typeof args[0] === "string" && args[0].startsWith("Google Maps JavaScript API error")) {
        console.warn(`${args[0].split("\n")[0]} (using the schematic map instead)`);
        for (const l of authListeners) l();
        return;
      }
      original(...args);
    };
  }
  return () => { authListeners.delete(listener); };
}

function usePrefersDark(): boolean {
  const [dark, setDark] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const sync = () => setDark(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);
  return dark;
}

function cssVar(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || "#888";
}

interface PinsOverlay extends google.maps.OverlayView { container: HTMLDivElement }

function makeOverlay(onDraw: () => void): PinsOverlay {
  class Overlay extends google.maps.OverlayView {
    container = document.createElement("div");
    constructor() {
      super();
      this.container.style.position = "absolute";
    }
    override onAdd() {
      this.getPanes()?.overlayMouseTarget.appendChild(this.container);
    }
    override draw() {
      onDraw();
    }
    override onRemove() {
      this.container.remove();
    }
  }
  return new Overlay();
}

function Layers({ features, highlight, dark }: { features: MapFeature[]; highlight: Highlight; dark: boolean }) {
  const map = useMap();
  const [overlay, setOverlay] = useState<PinsOverlay | null>(null);
  const [, setTick] = useState(0);
  const signature = useMemo(() => featureSignature(features), [features]);
  const featuresRef = useRef(features);
  featuresRef.current = features;

  // Camera: refit when the set of places changes or the panel is resized.
  useEffect(() => {
    if (!map) return;
    const fit = () => {
      const pts = focusPoints(featuresRef.current);
      if (pts.length === 0) return;
      const el = map.getDiv();
      const pad = Math.round(Math.max(18, Math.min(72, Math.min(el.clientWidth, el.clientHeight) * 0.16)));
      const b = new google.maps.LatLngBounds();
      for (const p of pts) b.extend(p);
      map.fitBounds(b, { top: pad + 20, right: pad + 20, bottom: pad, left: pad });
    };
    fit();
    const ro = new ResizeObserver(() => fit());
    ro.observe(map.getDiv());
    return () => ro.disconnect();
  }, [map, signature]);

  // Paths: per-day colours, a dashed transfer line, a dotted geodesic flight arc.
  useEffect(() => {
    if (!map) return;
    const lines: google.maps.Polyline[] = [];
    const hasHot = highlight.dayIndex != null;
    for (const p of pathsOf(features)) {
      if (p.points.length < 2) continue;
      if (p.role === "flight") {
        lines.push(new google.maps.Polyline({ map, path: p.points, geodesic: true, strokeOpacity: 0, zIndex: 2, icons: [{ icon: { path: google.maps.SymbolPath.CIRCLE, fillOpacity: 1, fillColor: cssVar("--accent"), strokeOpacity: 0, scale: 2 }, offset: "0", repeat: "9px" }] }));
      } else if (p.role === "transfer") {
        lines.push(new google.maps.Polyline({ map, path: p.points, strokeOpacity: 0, zIndex: 1, icons: [{ icon: { path: "M 0,-1 0,1", strokeOpacity: hasHot ? 0.3 : 0.8, strokeColor: cssVar("--ink-3"), scale: 2 }, offset: "0", repeat: "10px" }] }));
      } else {
        const hot = hasHot && p.dayIndex === highlight.dayIndex;
        const dim = hasHot && !hot;
        const color = cssVar(`--d${(((p.dayIndex ?? 0) % 7) + 7) % 7}`);
        lines.push(new google.maps.Polyline({ map, path: p.points, strokeColor: cssVar("--surface"), strokeOpacity: dim ? 0.2 : 0.9, strokeWeight: hot ? 9 : 7, zIndex: hot ? 5 : 3 }));
        lines.push(new google.maps.Polyline({ map, path: p.points, strokeColor: color, strokeOpacity: dim ? 0.25 : 1, strokeWeight: hot ? 5 : 3.5, zIndex: hot ? 6 : 4 }));
      }
    }
    return () => { for (const l of lines) l.setMap(null); };
  }, [map, features, highlight.dayIndex, dark]);

  // Pins live in one overlay so they are plain HTML (shared with the static map) and can animate.
  useEffect(() => {
    if (!map) return;
    const ov = makeOverlay(() => setTick((t) => t + 1));
    ov.setMap(map);
    setOverlay(ov);
    return () => { ov.setMap(null); setOverlay(null); };
  }, [map]);

  const projection = overlay?.getProjection();
  if (!overlay || !projection) return null;
  const hasHighlight = highlight.optionId != null || highlight.dayIndex != null;
  const placed = pinsOf(features).flatMap((pin) => {
    const px = projection.fromLatLngToDivPixel(new google.maps.LatLng(pin.lat, pin.lng));
    return px ? [{ pin, x: px.x, y: px.y }] : [];
  });
  const labels = layoutLabels(placed);
  return createPortal(
    placed.map(({ pin, x, y }) => {
      const hot = (highlight.optionId != null && pin.optionId === highlight.optionId) || (highlight.dayIndex != null && pin.dayIndex === highlight.dayIndex);
      return (
        <div key={pin.id} style={{ position: "absolute", left: x, top: y }}>
          <MapPinView pin={pin} highlighted={hot} dimmed={hasHighlight && !hot} labelSide={labels[pin.id] ?? "hidden"} />
        </div>
      );
    }),
    overlay.container,
  );
}

export default function GoogleLayer({ apiKey, features, highlight, onReady, onFail }: {
  apiKey: string; features: MapFeature[]; highlight: Highlight; onReady: () => void; onFail: () => void;
}) {
  const dark = usePrefersDark();
  const failRef = useRef(onFail);
  failRef.current = onFail;

  useEffect(() => {
    const w = window as typeof window & { gm_authFailure?: () => void };
    const prev = w.gm_authFailure;
    w.gm_authFailure = () => failRef.current();
    const stop = watchMapsAuthErrors(() => failRef.current());
    return () => { w.gm_authFailure = prev; stop(); };
  }, []);

  return (
    <APIProvider apiKey={apiKey} onError={() => failRef.current()}>
      <Map
        defaultCenter={{ lat: 16, lng: 108 }} defaultZoom={5} maxZoom={16} minZoom={2}
        styles={dark ? DARK : LIGHT} backgroundColor="transparent"
        disableDefaultUI clickableIcons={false} keyboardShortcuts={false} gestureHandling="greedy"
        onTilesLoaded={onReady} style={{ width: "100%", height: "100%" }}
      />
      <Layers features={features} highlight={highlight} dark={dark} />
    </APIProvider>
  );
}
