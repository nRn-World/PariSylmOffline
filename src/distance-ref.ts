// Enhetlig avståndsreferens och formatering för lista, detaljvy, sortering och karta.
import { distanceKm, STOCKHOLM_CENTER, type LatLng } from "./data";

export type DistanceRefKind = "address" | "user" | "map";

export type DistanceReference = {
  point: LatLng;
  kind: DistanceRefKind;
  labelSv: string;
  labelEn: string;
};

export function resolveDistanceReference(options: {
  searchPosition: LatLng | null;
  searchLabel?: string;
  userPosition: LatLng | null;
  mapReferenceCenter: LatLng | null;
}): DistanceReference {
  // Avståndet mäts alltid från den verkliga kartans mitt när användaren inte delat sin
  // position. Kartans mitt uppdateras vid varje moveend (zoom, filter, sökning, kluster).
  if (options.userPosition) {
    return {
      point: options.userPosition,
      kind: "user",
      labelSv: "Avstånd från din position",
      labelEn: "Distance from your position",
    };
  }
  return {
    point: options.mapReferenceCenter ?? options.searchPosition ?? STOCKHOLM_CENTER,
    kind: "map",
    labelSv: "Avstånd från kartans mitt",
    labelEn: "Distance from map centre",
  };
}

export function distanceFromReferenceKm(ref: DistanceReference, target: LatLng): number {
  return distanceKm(ref.point, target);
}

export function formatDistance(km: number, english = false): string {
  if (!Number.isFinite(km) || km < 0) return english ? "Unknown" : "Okänt";
  const meters = km * 1000;
  if (meters < 10) return "< 10 m";
  if (meters < 1000) {
    const rounded = Math.round(meters / 10) * 10;
    if (rounded >= 1000) return english ? "1.0 km" : "1,0 km";
    return `${rounded} m`;
  }
  const formatted = km.toFixed(1);
  return english ? `${formatted} km` : `${formatted.replace(".", ",")} km`;
}
