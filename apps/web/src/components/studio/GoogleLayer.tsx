"use client";

import type { MapFeature } from "@trip/protocol";
import { APIProvider, Map, useMap } from "@vis.gl/react-google-maps";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { featureSignature, focusPoints, groundModeOf, layoutLabels, pathsOf, pinsOf } from "@/lib/map";
import type { Highlight } from "./context";
import { MapPinView } from "./MapPin";

/**
 * A quiet base map in the app's own paper/ink palette: muted land and water, no POI or transit clutter, no road
 * shields, only the place names a traveler orients by. Our pins and day paths are the loudest thing on it.
 */
function mapStyle(c: { land: string; terrain: string; park: string; water: string; waterText: string; road: string; roadEdge: string; highway: string; text: string; halo: string; border: string }): google.maps.MapTypeStyle[] {
  return [
    { elementType: "geometry", stylers: [{ color: c.land }] },
    { elementType: "labels.icon", stylers: [{ visibility: "off" }] },
    { elementType: "labels.text.fill", stylers: [{ color: c.text }] },
    { elementType: "labels.text.stroke", stylers: [{ color: c.halo }, { weight: 3 }] },
    { featureType: "administrative", elementType: "geometry.stroke", stylers: [{ color: c.border }] },
    { featureType: "administrative.land_parcel", stylers: [{ visibility: "off" }] },
    { featureType: "administrative.neighborhood", stylers: [{ visibility: "off" }] },
    { featureType: "poi", stylers: [{ visibility: "off" }] },
    { featureType: "poi.park", elementType: "geometry", stylers: [{ visibility: "on" }, { color: c.park }] },
    { featureType: "landscape.man_made", elementType: "geometry", stylers: [{ color: c.land }] },
    { featureType: "landscape.natural", elementType: "geometry", stylers: [{ color: c.land }] },
    { featureType: "landscape.natural.landcover", elementType: "geometry", stylers: [{ color: c.terrain }] },
    { featureType: "landscape.natural.terrain", elementType: "geometry", stylers: [{ color: c.terrain }] },
    { featureType: "road", elementType: "geometry", stylers: [{ color: c.road }] },
    { featureType: "road", elementType: "geometry.stroke", stylers: [{ color: c.roadEdge }] },
    { featureType: "road.highway", elementType: "geometry", stylers: [{ color: c.highway }] },
    { featureType: "road", elementType: "labels.icon", stylers: [{ visibility: "off" }] },
    { featureType: "road.highway", elementType: "labels", stylers: [{ visibility: "off" }] },
    { featureType: "road.arterial", elementType: "labels.text", stylers: [{ visibility: "simplified" }] },
    { featureType: "road.local", elementType: "labels", stylers: [{ visibility: "off" }] },
    { featureType: "transit", stylers: [{ visibility: "off" }] },
    { featureType: "water", elementType: "geometry", stylers: [{ color: c.water }] },
    { featureType: "water", elementType: "labels.text.fill", stylers: [{ color: c.waterText }] },
    { featureType: "water", elementType: "labels.text.stroke", stylers: [{ visibility: "off" }] },
  ];
}

const LIGHT = mapStyle({ land: "#ece5d6", terrain: "#e4dfca", park: "#dde3c6", water: "#c4dcd8", waterText: "#5d8a86", road: "#f8f3e8", roadEdge: "#e0d8c5", highway: "#f1e4c8", text: "#6b6558", halo: "#f4efe5", border: "#c9bfa9" });
const DARK = mapStyle({ land: "#1d1b18", terrain: "#201f1a", park: "#1f2a1f", water: "#10282b", waterText: "#4d7f83", road: "#2a2722", roadEdge: "#1a1815", highway: "#352f27", text: "#9a9282", halo: "#121110", border: "#3a362f" });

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

/** Destination name -> the box that frames it. One lookup per name per page; a failed lookup is remembered too. */
const placeBoxes = new globalThis.Map<string, google.maps.LatLngBoundsLiteral | null>();
async function boxFor(place: string): Promise<google.maps.LatLngBoundsLiteral | null> {
  const key = place.trim().toLowerCase();
  if (placeBoxes.has(key)) return placeBoxes.get(key) ?? null;
  let box: google.maps.LatLngBoundsLiteral | null = null;
  try {
    const { Geocoder } = (await google.maps.importLibrary("geocoding")) as google.maps.GeocodingLibrary;
    const res = await new Geocoder().geocode({ address: place });
    box = res.results[0]?.geometry.viewport?.toJSON() ?? null;
  } catch {
    box = null; // no geocoding on this key, or nothing by that name: the wide view stays
  }
  placeBoxes.set(key, box);
  return box;
}

function Layers({ features, highlight, dark, place }: { features: MapFeature[]; highlight: Highlight; dark: boolean; place: string | null }) {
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
      map.fitBounds(b, { top: pad + 20, right: pad + 20, bottom: pad + 14, left: pad });
    };
    fit();
    const ro = new ResizeObserver(() => fit());
    ro.observe(map.getDiv());
    return () => ro.disconnect();
  }, [map, signature]);

  // Nothing to draw yet (the trip has a destination but no places): frame the destination itself, never a
  // leftover default. Until the lookup answers, the map shows the whole world.
  const empty = useMemo(() => focusPoints(features).length === 0, [features]);
  useEffect(() => {
    if (!map || !empty) return;
    let cancelled = false;
    if (!place?.trim()) { map.setCenter({ lat: 22, lng: 12 }); map.setZoom(2); return; }
    void boxFor(place).then((box) => {
      if (cancelled) return;
      if (box) map.fitBounds(box, 12);
      else { map.setCenter({ lat: 22, lng: 12 }); map.setZoom(2); }
    });
    return () => { cancelled = true; };
  }, [map, empty, place]);

  // Paths: per-day colours, a dashed transfer line, a dotted geodesic flight arc.
  useEffect(() => {
    if (!map) return;
    const lines: google.maps.Polyline[] = [];
    const hasHot = highlight.dayIndex != null && features.some((f) => f.dayIndex === highlight.dayIndex);
    for (const p of pathsOf(features)) {
      if (p.points.length < 2) continue;
      if (p.role === "flight" && groundModeOf(p.id)) {
        // By train, coach, car or ferry: a plain line between the two places, not a great-circle arc.
        const drive = groundModeOf(p.id) === "drive";
        lines.push(new google.maps.Polyline({ map, path: p.points, geodesic: false, strokeColor: cssVar("--surface"), strokeOpacity: 0.85, strokeWeight: 6, zIndex: 1 }));
        lines.push(drive
          ? new google.maps.Polyline({ map, path: p.points, geodesic: false, strokeColor: cssVar("--ink-2"), strokeOpacity: 0.95, strokeWeight: 3, zIndex: 2 })
          : new google.maps.Polyline({ map, path: p.points, geodesic: false, strokeOpacity: 0, zIndex: 2, icons: [{ icon: { path: "M 0,-1.6 0,1.6", strokeOpacity: 0.95, strokeColor: cssVar("--ink-2"), scale: 2.4 }, offset: "0", repeat: "13px" }] }));
      } else if (p.role === "flight") {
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
  // Dim the rest only when the highlight actually points at something on this map (a flight option has no pin).
  const hasHighlight = features.some((f) => (highlight.dayIndex != null && f.dayIndex === highlight.dayIndex) || (f.kind === "pin" && highlight.optionId != null && f.optionId === highlight.optionId));
  const placed = pinsOf(features).flatMap((pin) => {
    const px = projection.fromLatLngToDivPixel(new google.maps.LatLng(pin.lat, pin.lng));
    return px ? [{ pin, x: px.x, y: px.y }] : [];
  });
  const labels = layoutLabels(placed);
  return createPortal(
    // Keys carry the index: research can hand two places the same id, and both still need their own pin.
    placed.map(({ pin, x, y }, i) => {
      const hot = (highlight.optionId != null && pin.optionId === highlight.optionId) || (highlight.dayIndex != null && pin.dayIndex === highlight.dayIndex);
      return (
        <div key={`${pin.id}#${i}`} style={{ position: "absolute", left: x, top: y }}>
          <MapPinView pin={pin} highlighted={hot} dimmed={hasHighlight && !hot} labelSide={labels[pin.id] ?? "hidden"} />
        </div>
      );
    }),
    overlay.container,
  );
}

export default function GoogleLayer({ apiKey, features, highlight, onReady, onFail, place = null }: {
  apiKey: string; features: MapFeature[]; highlight: Highlight; onReady: () => void; onFail: () => void;
  /** The destination as the traveler named it; frames the map while there are no places to show yet. */
  place?: string | null;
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
        defaultCenter={{ lat: 22, lng: 12 }} defaultZoom={2} maxZoom={16} minZoom={1}
        styles={dark ? DARK : LIGHT} backgroundColor="transparent"
        disableDefaultUI clickableIcons={false} keyboardShortcuts={false} gestureHandling="greedy"
        onTilesLoaded={onReady} style={{ width: "100%", height: "100%" }}
      />
      <Layers features={features} highlight={highlight} dark={dark} place={place} />
    </APIProvider>
  );
}
