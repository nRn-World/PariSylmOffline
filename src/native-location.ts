// Robust GPS-/platshantering för både inbyggd app (Capacitor) och webb.
import { Capacitor } from "@capacitor/core";
import type { PermissionStatus, PositionOptions } from "@capacitor/geolocation";

export type NativePosition = {
  lat: number;
  lng: number;
  accuracy: number;
  heading: number | null;
};

export type LocationErrorReason =
  | "geolocation-missing"
  | "permission-denied"
  | "location-disabled"
  | "timeout"
  | "position-unavailable";

export class LocationError extends Error {
  readonly reason: LocationErrorReason;
  readonly cause?: unknown;
  constructor(reason: LocationErrorReason, cause?: unknown) {
    super(reason);
    this.name = "LocationError";
    this.reason = reason;
    if (cause !== undefined) this.cause = cause;
  }
}

type PositionCallback = (position: NativePosition) => void;
type ErrorCallback = (error?: unknown) => void;

const HIGH_ACCURACY_OPTIONS: PositionOptions = {
  enableHighAccuracy: true,
  timeout: 10_000,
  maximumAge: 15_000,
  enableLocationFallback: true,
};

const BALANCED_OPTIONS: PositionOptions = {
  enableHighAccuracy: false,
  timeout: 10_000,
  maximumAge: 300_000,
  enableLocationFallback: true,
};

const DISABLED_CODES = new Set([
  "OS-PLUG-GLOC-0007",
  "OS-PLUG-GLOC-0009",
  "OS-PLUG-GLOC-0016",
  "OS-PLUG-GLOC-0017",
]);

function isNativePlatform(): boolean {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

function toNativePosition(position: {
  coords: { latitude: number; longitude: number; accuracy: number; heading: number | null };
}): NativePosition {
  return {
    lat: position.coords.latitude,
    lng: position.coords.longitude,
    accuracy: position.coords.accuracy,
    heading: Number.isFinite(position.coords.heading as number) ? position.coords.heading : null,
  };
}

export function classifyLocationError(error: unknown): LocationError {
  if (error instanceof LocationError) return error;
  const code = typeof error === "object" && error !== null && "code" in error
    ? (error as { code?: unknown }).code
    : undefined;
  const msg = typeof error === "object" && error !== null && "message" in error
    ? String((error as { message?: unknown }).message).toLowerCase()
    : String(error ?? "").toLowerCase();

  if (code === "OS-PLUG-GLOC-0003" || code === "OS-PLUG-GLOC-0018" || code === 1) {
    return new LocationError("permission-denied", error);
  }
  if (typeof code === "string" && DISABLED_CODES.has(code)) {
    return new LocationError("location-disabled", error);
  }
  if (code === "OS-PLUG-GLOC-0010" || code === 3) return new LocationError("timeout", error);
  if (code === 2) return new LocationError("position-unavailable", error);

  if (msg.includes("not enabled") || msg.includes("location services") || msg.includes("turned off")) {
    return new LocationError("location-disabled", error);
  }
  if (msg.includes("denied") || msg.includes("permission")) return new LocationError("permission-denied", error);
  if (msg.includes("timeout") || msg.includes("in time")) return new LocationError("timeout", error);
  return new LocationError("position-unavailable", error);
}

export function locationErrorMessage(error: unknown): string {
  const native = isNativePlatform();
  switch (classifyLocationError(error).reason) {
    case "geolocation-missing":
      return "Din webbläsare saknar stöd för GPS";
    case "permission-denied":
      return native
        ? "Platsbehörighet nekades. Tillåt plats för ParkiSthlm i telefonens inställningar."
        : "Platsbehörighet nekades. Tillåt plats för sidan i webbläsaren (och enhetens platsinställningar) och ladda om.";
    case "location-disabled":
      return native
        ? "Platstjänster (GPS) är avstängda. Slå på plats i telefonens inställningar."
        : "Platstjänster är avstängda. Slå på plats i enhetens inställningar.";
    case "timeout":
      return "GPS-signalen tog för lång tid. Försök igen eller gå utomhus.";
    case "position-unavailable":
      return "Kunde inte läsa din position just nu. Försök igen om en stund.";
  }
}

async function ensureNativePermission(): Promise<{ hasFine: boolean; hasCoarse: boolean }> {
  const { Geolocation } = await import("@capacitor/geolocation");
  let perms: PermissionStatus;
  try {
    perms = await Geolocation.checkPermissions();
    if (perms.location !== "granted" && perms.coarseLocation !== "granted") {
      perms = await Geolocation.requestPermissions();
    }
  } catch (error) {
    throw classifyLocationError(error);
  }
  const hasFine = perms.location === "granted";
  const hasCoarse = perms.coarseLocation === "granted";
  if (!hasFine && !hasCoarse) throw new LocationError("permission-denied");
  return { hasFine, hasCoarse };
}

function getBrowserPosition(options: PositionOptions): Promise<NativePosition> {
  return new Promise((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(
      (position) => resolve(toNativePosition(position)),
      (error) => reject(classifyLocationError(error)),
      options,
    );
  });
}

function isFatalLocationError(err: LocationError): boolean {
  return err.reason === "permission-denied" || err.reason === "location-disabled";
}

function getOneShotNativeWatch(hasFine: boolean): Promise<NativePosition> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let watchId: string | null = null;
    const cleanup = () => {
      if (watchId) {
        const id = watchId;
        watchId = null;
        void import("@capacitor/geolocation").then(({ Geolocation }) => Geolocation.clearWatch({ id }));
      }
    };
    const timer = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new LocationError("timeout"));
    }, 10_000);

    void import("@capacitor/geolocation")
      .then(({ Geolocation }) =>
        Geolocation.watchPosition(
          { enableHighAccuracy: hasFine, timeout: 10_000, maximumAge: 300_000, enableLocationFallback: true },
          (pos, err) => {
            if (settled) return;
            if (pos) {
              settled = true;
              window.clearTimeout(timer);
              cleanup();
              resolve(toNativePosition(pos));
            } else if (err) {
              const classified = classifyLocationError(err);
              if (isFatalLocationError(classified)) {
                settled = true;
                window.clearTimeout(timer);
                cleanup();
                reject(classified);
              }
            }
          },
        ),
      )
      .then((id) => {
        watchId = id;
        if (settled) cleanup();
      })
      .catch((err) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        reject(classifyLocationError(err));
      });
  });
}

/** Hämtar en position med flera automatiska fallbacks (hög precision -> balanserad -> engångs-watch -> WebView). */
export async function getCurrentLocation(): Promise<NativePosition> {
  if (isNativePlatform()) {
    const { Geolocation } = await import("@capacitor/geolocation");
    const { hasFine } = await ensureNativePermission();
    let lastError: unknown;

    if (hasFine) {
      try {
        return toNativePosition(await Geolocation.getCurrentPosition(HIGH_ACCURACY_OPTIONS));
      } catch (error) {
        lastError = error;
        console.warn("[ParkiSthlm:Location] High-accuracy getCurrentPosition failed:", error);
        const classified = classifyLocationError(error);
        if (isFatalLocationError(classified)) throw classified;
      }
    }

    try {
      return toNativePosition(await Geolocation.getCurrentPosition(BALANCED_OPTIONS));
    } catch (error) {
      lastError = error;
      console.warn("[ParkiSthlm:Location] Balanced getCurrentPosition failed:", error);
      const classified = classifyLocationError(error);
      if (isFatalLocationError(classified)) throw classified;
    }

    try {
      return await getOneShotNativeWatch(hasFine);
    } catch (error) {
      lastError = error;
      console.warn("[ParkiSthlm:Location] One-shot watchPosition fallback failed:", error);
      const classified = classifyLocationError(error);
      if (isFatalLocationError(classified)) throw classified;
    }

    if (navigator.geolocation) {
      try {
        return await getBrowserPosition(BALANCED_OPTIONS);
      } catch (error) {
        console.warn("[ParkiSthlm:Location] WebView geolocation fallback failed:", error);
      }
    }

    throw classifyLocationError(lastError);
  }

  if (!navigator.geolocation) throw new LocationError("geolocation-missing");
  try {
    return await getBrowserPosition(HIGH_ACCURACY_OPTIONS);
  } catch (error) {
    const classified = classifyLocationError(error);
    if (isFatalLocationError(classified)) throw classified;
    return getBrowserPosition(BALANCED_OPTIONS);
  }
}

/** Följer positionen löpande. Returnerar en funktion som stoppar spårningen. */
export function watchLocation(onPosition: PositionCallback, onError: ErrorCallback): () => void {
  if (isNativePlatform()) {
    let watchId: string | null = null;
    let stopped = false;
    void (async () => {
      const { Geolocation } = await import("@capacitor/geolocation");
      const { hasFine } = await ensureNativePermission();
      if (stopped) return;
      const opts: PositionOptions = { enableHighAccuracy: hasFine, timeout: 20_000, maximumAge: 5_000, enableLocationFallback: true };
      const id = await Geolocation.watchPosition(opts, (pos, err) => {
        if (stopped) return;
        if (err || !pos) { onError(classifyLocationError(err)); return; }
        onPosition(toNativePosition(pos));
      });
      if (stopped) { void Geolocation.clearWatch({ id }); return; }
      watchId = id;
    })().catch((err) => { if (!stopped) onError(classifyLocationError(err)); });
    return () => {
      stopped = true;
      if (watchId) {
        const idToClear = watchId;
        void import("@capacitor/geolocation").then(({ Geolocation }) => Geolocation.clearWatch({ id: idToClear }));
      }
    };
  }

  if (!navigator.geolocation) { onError(new LocationError("geolocation-missing")); return () => undefined; }
  const watchId = navigator.geolocation.watchPosition(
    (pos) => onPosition(toNativePosition(pos)),
    (err) => onError(classifyLocationError(err)),
    { enableHighAccuracy: true, timeout: 20_000, maximumAge: 5_000 },
  );
  return () => navigator.geolocation.clearWatch(watchId);
}
