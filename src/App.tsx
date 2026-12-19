import { FormEvent, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Map as MapLibreMap, Marker as MapLibreMarker, setWorkerUrl } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import type { Feature as GeoFeature, FeatureCollection as GeoFeatureCollection } from "geojson";
import { ensureIdbVersion, idbDel, idbGet, idbSet } from "./idb-cache";
import { trackEvent } from "./analytics";
import wazeLogo from "./assets/waze-logo.webp";
import { downloadTiles, nativeTileRequestTransform } from "./tile-cache";
import {
  cancelScheduledNotification,
  getCurrentLocation,
  initNativeShell,
  isNativeApp,
  locationErrorMessage,
  openExternalUrl as openNativeUrl,
  openNavigation,
  registerAndroidBackButton,
  requestNotificationPermission,
  scheduleNotificationAt,
  setNativeStatusBar,
  showNotification,
  watchLocation,
} from "./native";
import {
  MAX_FEE_CALCULATION_DAYS,
  type TariffFeeCalculation,
  calculateTariffFee,
  isTariffId,
  nextFreeBoundary,
  nextPriceChange,
} from "./tariff-pricing";
import {
  DRIVING_PITCH,
  OSM_RASTER_STYLE,
  applyMap3dInteractions,
  boundsOf,
  circlePolygon,
  clusterPlacesForViewport,
  emptyFeatureCollection,
  escapeHtml,
  makeMarkerElement,
  readMap3dEnabled,
  removeAllMarkers,
  syncMarkers,
  toLatLng,
  toLngLat,
  writeMap3dEnabled,
} from "./maplibre-map";
import {
  fixKnownTypos,
  isForbiddenOfficialRule,
  isRestrictedAccessText,
  isTestOrJunkPlace,
  isUncertainOfficialTypeCode,
  normalizeRuleTypeLabel,
  normalizeTownCase,
  sanitizeAddress,
  sanitizePlaceName,
  stripFacilityCode,
  stripMissingAddressNote,
} from "./name-sanitizer";
import { canonicalOperatorName, dedupePlacesUnified, sourceDisplayLabel } from "./dedupe";
import {
  distanceFromReferenceKm,
  formatDistance as formatRefDistance,
  resolveDistanceReference,
} from "./distance-ref";
import { parseMcTariffId, resolvePriceNow } from "./price-now";
import {
  aggregateEvConnections,
  hasEvCharging,
  localizeEvStatus,
  localizeEvType,
  formatKw,
  mapOcmConnectionType,
  maxPowerKw,
  normalizeEvCurrentType,
  parseOsmEvSockets,
  totalConnectorCount,
  translateEvUsageCost,
} from "./ev-grouping";
import {
  emptyFilterExplanation,
  filterPlacesSingleSource,
  type CategoryFilter,
  type EvConnectorFilter,
  type FilterCriteria,
  type VehicleProfile,
} from "./place-filtering";
import { STOCKHOLM_DISTRICTS, detectSearchIntent, suggestDidYouMean } from "./search-helpers";
import { buildDeepLinkUrl, buildShareDescription, buildShareTitle, parseDeepLink } from "./deep-links";

setWorkerUrl(workerUrl);
import { AnimatePresence, motion } from "framer-motion";
import {
  Accessibility,
  Bell,
  CreditCard,
  Database,
  Gauge,
  Home,
  ShieldCheck,
  Wallet,
  BellOff,
  BellRing,
  Bike,
  Box as BoxIcon,
  Building2,
  CarFront,
  ChevronDown,
  ChevronUp,
  CircleAlert,
  Crosshair,
  Download,
  ExternalLink,
  Heart,
  Info,
  ListFilter,
  LocateFixed,
  Map as MapIcon,
  MapPin,
  Menu,
  Moon,
  Navigation,
  ParkingCircle,
  RefreshCw,
  Route,
  Save,
  Search,
  Settings2,
  Share2,
  SlidersHorizontal,
  Sun,
  Warehouse,
  Wifi,
  WifiOff,
  X,
  Zap,
  Clock3,
  Timer as TimerIcon,
  Trash2,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import {
  distanceKm,
  getCurrentPrice,
  LOCAL_PARKING,
  OFFLINE_BASE_ROADS,
  type EvConnection,
  type ParkingPlace,
  type VisitorPrice,
  STOCKHOLM_CENTER,
  TARIFFS,
  type LatLng,
  type TariffId,
} from "./data";
import { TAX_AREAS, taxAreaContains } from "./tariff-areas";
import { LOCALE, lang, setLang, tr } from "./i18n";
import { IntroVideo } from "./IntroVideo";
import { maybeRequestInAppReview, recordAppLaunch } from "./in-app-review";
import { PaymentCard } from "./PaymentCard";
import { STOCKHOLM_HUBS } from "./stockholm-hubs";
import { isInsideStockholm, isNonStockholmTown, isValidCoordinate, mentionsFarOutsideStockholm } from "./stockholm-boundary";

type Category = CategoryFilter;
type NavigationStep = { instruction: string; distance: number; location: LatLng };
type AreaScope = { center: LatLng; label: string; radiusKm: number; bounds?: { north: number; south: number; east: number; west: number } };
type RouteInfo = {
  distance: number;
  minutes: number;
  fallback: boolean;
  destination: ParkingPlace;
  positions: LatLng[];
  steps: NavigationStep[];
  currentStep: number;
  remainingMeters: number;
  tracking: boolean;
  arrived: boolean;
};
type SearchLocation = { name: string; lat: number; lng: number; type: string };
type InstallPlatform = "android" | "ios";
type ResultSort = "distance" | "price" | "free" | "power";
type ReminderLeadMinutes = 15 | 30;
type DiscTimer = { endsAt: number; minutes: number; placeId: string; placeName: string };
// En notis kan erbjuda en åtgärd, t.ex. Ångra efter ett misstag.
type NoticeAction = { label: string; run: () => void };
const DISC_TIMER_STORAGE_KEY = "parksthlm-disc-timer-v1";
const DISC_PRESETS = [30, 60, 120, 180];
const DISC_WARN_MINUTES = 10;
// P-skivan är ett tillval: den går att stänga av helt så att platskorten inte tjatar
// om timern. Valet sparas på enheten.
const DISC_ENABLED_STORAGE_KEY = "parksthlm-disc-enabled";
const readDiscEnabled = () => localStorage.getItem(DISC_ENABLED_STORAGE_KEY) !== "false";
type ParkedCar = {
  lat: number;
  lng: number;
  address: string;
  savedAt: number;
  note: string;
  spot: string;
  source: "parking" | "gps" | "search" | "map";
  // Taxeläget sparas vid parkeringstillfället. Äldre sparade bilar saknar fälten,
  // så de läses som null och appen visar då bara platsen.
  tariff: TariffId | null;
  tariffLabel: string | null;
  // Priset som visades på platsen, även när det är ett p-hus med fast avgift
  // (taxa 1–5 saknas då). Äldre sparade bilar saknar fältet.
  priceLabel: string | null;
  reminder: boolean;
  reminderLead?: ReminderLeadMinutes;
  // Regnr-snapshot från profilen vid parkeringstillfället (valfritt).
  reg: string | null;
  // Maxtid och timpris från platsen vid spartillfället (äldre poster saknar fälten).
  maxMinutes?: number | null;
  rateKrPerHour?: number | null;
  freeParking?: boolean | null;
  placeName?: string | null;
};
type BeforeInstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};

// Publika Overpass-instanser. openstreetmap.fr är mest stabil just nu,
// följt av private.coffee och overpass-api.de. Varje försök har en tidsgräns.
const OVERPASS_ENDPOINTS = [
  "https://overpass.openstreetmap.fr/api/interpreter",
  "https://overpass.private.coffee/api/interpreter",
  "https://overpass-api.de/api/interpreter",
];
const OVERPASS_TIMEOUT_MS = 4_500;
const OVERPASS_TOTAL_BUDGET_MS = 9_000;
const MAX_AREA_RADIUS_KM = 5;
const NON_PUBLIC_OSM_ACCESS = new Set(["private", "no", "permit", "employees"]);
const PWA_INSTALL_DISMISSAL_KEY = "parksthlm-pwa-install-dismissed-v4";
const AREA_SEARCH_RADIUS_KM = 1.15;
const FAVORITES_STORAGE_KEY = "parksthlm-favorites-v1";
const PARKED_CAR_STORAGE_KEY = "parksthlm-parked-car-v1";
const VEHICLE_PROFILE_STORAGE_KEY = "parksthlm-vehicle-profile-v1";
const VEHICLE_REG_STORAGE_KEY = "parksthlm-vehicle-reg-v1";

// Svenskt regnr: versaler + siffror, max 7 tecken (ABC123 / ABC12X). Tomt = valfritt.
function normalizeReg(value: string): string {
  return value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 7);
}
// Listan visar en sida i taget – annars går resten av de tusentals platserna inte att nå.
const RESULTS_PAGE_SIZE = 20;
const RESULT_SORTS: { value: ResultSort; label: string }[] = [
  { value: "distance", label: "Närmast" },
  { value: "price", label: "Billigast" },
  { value: "free", label: "Gratis nu" },
];
const EV_RESULT_SORTS: { value: ResultSort; label: string }[] = [
  ...RESULT_SORTS,
  { value: "power", label: "Starkast" },
];
const REMINDER_LEAD_OPTIONS: ReminderLeadMinutes[] = [15, 30];
// Sparade bilar från äldre versioner saknar vald framförhållning. Femton minuter
// är samma beteende som tidigare och används därför som standard.
// Höjs när tolkningen av Trafikkontorets föreskrifter ändras – då måste gamla cachade
// poster läsas om i stället för att ligga kvar utan nya fält.
const OFFICIAL_DATA_CACHE_VERSION = 11;
const OFFLINE_MIN_ZOOM = 10;
const OFFLINE_MAX_ZOOM = 16;
// Tak för offline-nedladdningen: skyddar telefonens lagring och OpenStreetMap tileservrar.
const MAX_OFFLINE_TILES = 2500;
// Genomsnittlig OSM-tile är ca 25 kB.
const OFFLINE_TILE_KB = 25;

function offlineTileSizeLabel(tileCount: number) {
  return `${Math.max(1, Math.round((tileCount * OFFLINE_TILE_KB) / 1024))} MB`;
}

function collectOfflineTileUrls(bounds: { north: number; south: number; east: number; west: number }) {
  const urls: string[] = [];
  for (let zoom = OFFLINE_MIN_ZOOM; zoom <= OFFLINE_MAX_ZOOM; zoom += 1) {
    const tiles = 2 ** zoom;
    const xMin = Math.max(0, Math.floor(((bounds.west + 180) / 360) * tiles));
    const xMax = Math.min(tiles - 1, Math.floor(((bounds.east + 180) / 360) * tiles));
    if (xMax < xMin) continue;
    const latRad = (lat: number) => (lat * Math.PI) / 180;
    const yMin = Math.max(0, Math.floor((1 - Math.log(Math.tan(latRad(bounds.north)) + 1 / Math.cos(latRad(bounds.north))) / Math.PI) / 2 * tiles));
    const yMax = Math.min(tiles - 1, Math.floor((1 - Math.log(Math.tan(latRad(bounds.south)) + 1 / Math.cos(latRad(bounds.south))) / Math.PI) / 2 * tiles));
    if (yMax < yMin) continue;
    for (let x = xMin; x <= xMax; x += 1) {
      for (let y = yMin; y <= yMax; y += 1) {
        urls.push(`https://tile.openstreetmap.org/${zoom}/${x}/${y}.png`);
        // Avbryt tidigt i stället för att bygga en orimligt stor lista.
        if (urls.length > MAX_OFFLINE_TILES) return urls;
      }
    }
  }
  return urls;
}

const VEHICLE_PROFILES: Record<VehicleProfile, { label: string; filter: Category; description: string }> = {
  car: { label: "Bil", filter: "all", description: "Visar vanliga bilparkeringar (döljer reserverade)" },
  ev: { label: "Elbil", filter: "ev", description: "Visar publika laddplatser" },
  mc: { label: "MC", filter: "mc", description: "Visar MC-parkeringar" },
  disabled: { label: "Rörelsehindrad", filter: "disabled", description: "Visar platser för PRH-tillstånd" },
};

function readLocalStorage<T>(key: string, fallback: T): T {
  try {
    const value = localStorage.getItem(key);
    return value ? JSON.parse(value) as T : fallback;
  } catch {
    return fallback;
  }
}

// Stora JSON-cachar (parkeringsdata, föreskrifter) ligger i IndexedDB – localStorage
// slår i taket vid ~5–10 MB. Gamla localStorage-poster läses en sista gång och
// flyttas över automatiskt. Små inställningar stannar i localStorage.
async function readJsonCache<T>(key: string): Promise<T | null> {
  // Vid start läses alltid den paketerade ögonblicksbilden direkt – cachen rörs inte
  // förrän uppstarten är klar, så en långsam eller låst IndexedDB kan aldrig stoppa den.
  if (preferBundledSnapshot) return null;
  const fromIdb = await idbGet<T>(key);
  if (fromIdb) return fromIdb;
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as T;
    void idbSet(key, parsed);
    localStorage.removeItem(key);
    return parsed;
  } catch {
    try {
      localStorage.removeItem(key);
    } catch {
      // Cachen är valfri – ett misslyckat borttag stör inte appen.
    }
    return null;
  }
}

async function writeJsonCache(key: string, value: unknown): Promise<void> {
  if (await idbSet(key, value)) return;
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    try {
      localStorage.removeItem(key);
    } catch {
      // Cachen är valfri – full lagring ska inte krascha appen.
    }
  }
}

async function deleteJsonCache(key: string): Promise<void> {
  await idbDel(key);
  try {
    localStorage.removeItem(key);
  } catch {
    // Cachen är valfri – ett misslyckat borttag stör inte appen.
  }
}

function isIosDevice() {
  return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
}

function hasRecentPwaInstallDismissal() {
  return sessionStorage.getItem(PWA_INSTALL_DISMISSAL_KEY) === "true";
}

function normalize(value: string) {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
}

function reminderLeadOf(parked: ParkedCar | null | undefined): ReminderLeadMinutes {
  return parked?.reminderLead === 30 ? 30 : 15;
}

function normalizeParkedCar(value: ParkedCar | null): ParkedCar | null {
  if (!value) return null;
  return {
    ...value,
    priceLabel: value.priceLabel ?? null,
    reminderLead: reminderLeadOf(value),
    maxMinutes: value.maxMinutes ?? null,
    rateKrPerHour: value.rateKrPerHour ?? null,
    freeParking: value.freeParking ?? null,
    placeName: value.placeName ?? null,
  };
}

type ServiceSeason = { startMonth: number; startDay: number; endMonth: number; endDay: number };
type ServiceScheduleException = { parity?: "even" | "odd"; range?: ServiceSeason };
type ServiceScheduleRule = {
  weekday: number;
  startMinutes: number;
  endMinutes: number;
  requiredRange?: ServiceSeason;
  requiredParity?: "even" | "odd";
  exceptions: ServiceScheduleException[];
};
type ServiceOccurrence = { start: Date; end: Date };
type ResidentPermitInfo = { monthly: number | null; daily: number | null; unavailable: boolean; tariff: TariffId | null };

type EvOperator = { id: string; label: string; ios: string; android: string; site: string };

const SERVICE_WEEKDAYS = ["sondag", "mandag", "tisdag", "onsdag", "torsdag", "fredag", "lordag"];
const SERVICE_MONTHS: Record<string, number> = {
  januari: 1, februari: 2, mars: 3, april: 4, maj: 5, juni: 6,
  juli: 7, augusti: 8, september: 9, oktober: 10, november: 11, december: 12,
};
const SERVICE_SCHEDULE_CACHE = new Map<string, ServiceScheduleRule | null>();
const SERVICE_TONIGHT_HOURS = 24;
const SERVICE_WARNING_HOURS = 48;



// Operatörslänkarna identifierades mot officiella appbutiker och operatörssidor.
// De visas bara när platsens eget namn gör operatören trolig.
const EV_OPERATOR_APPS: Record<string, EvOperator> = {
  incharge: {
    id: "incharge",
    label: "Vattenfall InCharge",
    ios: "https://apps.apple.com/se/app/vattenfall-incharge/id885790133",
    android: "https://play.google.com/store/apps/details?id=nl.nuon.laadpunten&hl=en_US",
    site: "https://incharge.vattenfall.se/ladda-pa-vagen/hitta-laddstationer",
  },
  mer: {
    id: "mer",
    label: "Mer",
    ios: "https://apps.apple.com/se/app/mer-connect/id6468959214",
    android: "https://play.google.com/store/apps/details?id=eco.mer.connect.app&hl=en_US",
    site: "https://se.mer.eco/en/public-ev-charging/charging-map/",
  },
  recharge: {
    id: "recharge",
    label: "Recharge",
    ios: "https://apps.apple.com/se/app/recharge/id6472725802",
    android: "https://play.google.com/store/apps/details?id=no.recharge.app&hl=en_US",
    site: "https://rechargeinfra.com/charging-map/",
  },
  edri: {
    id: "edri",
    label: "E.ON Drive Public",
    ios: "https://apps.apple.com/se/app/e-on-drive-public/id6754163845",
    android: "https://play.google.com/store/apps/details?id=com.edri.dk",
    site: "https://www.edri.com/where-to-charge",
  },
  circlek: {
    id: "circlek",
    label: "Circle K Charge",
    ios: "https://apps.apple.com/se/app/circle-k-charge/id1495777592",
    android: "https://play.google.com/store/apps/details?id=com.circlek.ev",
    site: "https://www.circlek.se/laddning/laddkarta",
  },
  okq8: {
    id: "okq8",
    label: "OKQ8 Elbilsladdning",
    ios: "https://apps.apple.com/se/app/okq8-elbilsladdning/id1484918898",
    android: "https://play.google.com/store/apps/details?id=com.okq8.elbilsladdning",
    site: "https://www.okq8.se/elbilsladdning/ladda-pa-vagen/",
  },
  tesla: {
    id: "tesla",
    label: "Tesla",
    ios: "https://apps.apple.com/us/app/tesla/id582007913",
    android: "https://play.google.com/store/apps/details?id=com.teslamotors.tesla",
    site: "https://www.tesla.com/findus/list/superchargers/Sweden",
  },
  ionity: {
    id: "ionity",
    label: "Ionity",
    ios: "https://apps.apple.com/us/app/ionity/id1551448692",
    android: "https://play.google.com/store/apps/details?id=com.cleevio.ionity.android.app",
    site: "https://www.ionity.eu/network",
  },
  fastned: {
    id: "fastned",
    label: "Fastned",
    ios: "https://apps.apple.com/us/app/fastned-ev-charging-app/id1485702761",
    android: "https://play.google.com/store/apps/details?id=nl.fastned.my",
    site: "https://www.fastnedcharging.com/en/locations",
  },
};

function serviceDateInSeason(date: Date, season: ServiceSeason) {
  const value = (date.getMonth() + 1) * 100 + date.getDate();
  const start = season.startMonth * 100 + season.startDay;
  const end = season.endMonth * 100 + season.endDay;
  return start <= end ? value >= start && value <= end : value >= start || value <= end;
}

function isoWeekParity(date: Date): "even" | "odd" {
  const target = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const day = (target.getDay() + 6) % 7;
  target.setDate(target.getDate() - day + 3);
  const firstThursday = new Date(target.getFullYear(), 0, 4);
  const firstDay = (firstThursday.getDay() + 6) % 7;
  firstThursday.setDate(firstThursday.getDate() - firstDay + 3);
  const week = 1 + Math.round((target.getTime() - firstThursday.getTime()) / (7 * 24 * 60 * 60 * 1000));
  return week % 2 === 0 ? "even" : "odd";
}

function parseServiceSchedule(text: string): ServiceScheduleRule | null {
  const cleaned = text.replace(/\s+/g, " ").replace(/[–—]/g, "-").trim();
  if (!cleaned) return null;
  const lower = normalize(cleaned);
  const weekday = SERVICE_WEEKDAYS.findIndex((day) => lower.includes(day));
  if (weekday < 0) return null;
  const timeMatch = lower.match(/(\d{1,2})[.:](\d{2})\s*(?:-|till)\s*(\d{1,2})[.:](\d{2})/);
  if (!timeMatch) return null;
  const startHour = Number(timeMatch[1]);
  const startMinute = Number(timeMatch[2]);
  const endHour = Number(timeMatch[3]);
  const endMinute = Number(timeMatch[4]);
  if (startHour > 24 || endHour > 24 || startMinute > 59 || endMinute > 59) return null;
  const rangePattern = /(\d{1,2})(?::e)?\s+([a-z]+)\s*(?:-|till)\s*(\d{1,2})(?::e)?\s+([a-z]+)/g;
  let requiredRange: ServiceSeason | undefined;
  let requiredParity: "even" | "odd" | undefined;
  const exceptions: ServiceScheduleException[] = [];
  let match: RegExpExecArray | null;
  while ((match = rangePattern.exec(lower)) !== null) {
    const startMonth = SERVICE_MONTHS[match[2]];
    const endMonth = SERVICE_MONTHS[match[4]];
    const startDay = Number(match[1]);
    const endDay = Number(match[3]);
    if (!startMonth || !endMonth || startDay < 1 || startDay > 31 || endDay < 1 || endDay > 31) continue;
    const range = { startMonth, startDay, endMonth, endDay };
    const contextStart = Math.max(0, match.index - 80);
    const context = lower.slice(contextStart, match.index + match[0].length + 20);
    const excluded = /\butom\b/.test(lower.slice(contextStart, match.index));
    const even = /\bjamna veck/.test(context);
    const odd = /\budda veck/.test(context);
    const parity = even === odd ? undefined : even ? "even" : "odd";
    if (excluded) {
      exceptions.push(parity ? { parity, range } : { range });
    } else if (!requiredRange) {
      requiredRange = range;
      requiredParity = parity;
    }
  }
  return {
    weekday,
    startMinutes: startHour * 60 + startMinute,
    endMinutes: endHour * 60 + endMinute,
    requiredRange,
    requiredParity,
    exceptions,
  };
}

function getServiceSchedule(text?: string | null): ServiceScheduleRule | null {
  if (!text) return null;
  const cached = SERVICE_SCHEDULE_CACHE.get(text);
  if (cached !== undefined) return cached;
  const parsed = parseServiceSchedule(text);
  SERVICE_SCHEDULE_CACHE.set(text, parsed);
  return parsed;
}

function serviceDateIsActive(rule: ServiceScheduleRule, date: Date) {
  if (rule.requiredRange && !serviceDateInSeason(date, rule.requiredRange)) return false;
  if (rule.requiredParity && isoWeekParity(date) !== rule.requiredParity) return false;
  return !rule.exceptions.some((exception) => {
    if (exception.parity && isoWeekParity(date) !== exception.parity) return false;
    if (exception.range && !serviceDateInSeason(date, exception.range)) return false;
    return true;
  });
}

function nextServiceOccurrence(text: string | null | undefined, from: Date, horizonHours = SERVICE_WARNING_HOURS): ServiceOccurrence | null {
  const rule = getServiceSchedule(text);
  if (!rule) return null;
  const horizonMs = horizonHours * 60 * 60 * 1000;
  const horizonEnd = from.getTime() + horizonMs;
  const lastOffset = Math.max(2, Math.ceil(horizonHours / 24) + 1);
  for (let offset = -1; offset <= lastOffset; offset += 1) {
    const day = new Date(from);
    day.setHours(0, 0, 0, 0);
    day.setDate(day.getDate() + offset);
    if (day.getDay() !== rule.weekday || !serviceDateIsActive(rule, day)) continue;
    const start = new Date(day);
    start.setHours(Math.floor(rule.startMinutes / 60), rule.startMinutes % 60, 0, 0);
    const end = new Date(day);
    end.setHours(Math.floor(rule.endMinutes / 60), rule.endMinutes % 60, 0, 0);
    if (end.getTime() <= start.getTime()) end.setDate(end.getDate() + 1);
    if (end.getTime() > from.getTime() && start.getTime() <= horizonEnd) return { start, end };
  }
  return null;
}

function findServiceWarningNear(places: ParkingPlace[], lat: number, lng: number, from: Date, horizonHours = SERVICE_WARNING_HOURS, maxKm = 0.075): { place: ParkingPlace; occurrence: ServiceOccurrence } | null {
  let best: { place: ParkingPlace; occurrence: ServiceOccurrence } | null = null;
  places.forEach((place) => {
    if (!place.serviceText) return;
    if (distanceKm([lat, lng], [place.lat, place.lng]) > maxKm) return;
    const occurrence = nextServiceOccurrence(place.serviceText, from, horizonHours);
    if (!occurrence) return;
    if (!best || occurrence.start.getTime() < best.occurrence.start.getTime()) best = { place, occurrence };
  });
  return best;
}

function formatServiceOccurrence(occurrence: ServiceOccurrence, now: Date, english = lang === "en") {
  const time = `${formatClock(occurrence.start)}–${formatClock(occurrence.end)}`;
  if (occurrence.start.getTime() <= now.getTime() && occurrence.end.getTime() > now.getTime()) {
    return english ? `Ongoing now until ${formatClock(occurrence.end)}` : `Pågår nu till ${formatClock(occurrence.end)}`;
  }
  const startDay = new Date(occurrence.start);
  startDay.setHours(0, 0, 0, 0);
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const tomorrow = new Date(today);
  tomorrow.setDate(tomorrow.getDate() + 1);
  if (startDay.getTime() === today.getTime()) return english ? `Today ${time}` : `Idag ${time}`;
  if (startDay.getTime() === tomorrow.getTime()) return english ? `Tomorrow ${time}` : `I morgon ${time}`;
  return `${occurrence.start.toLocaleDateString(LOCALE, { weekday: "long", day: "numeric", month: "long" })} ${time}`;
}

function residentPermitOf(text: string | null | undefined): ResidentPermitInfo | null {
  if (!text) return null;
  const lower = normalize(text);
  const tariffMatch = lower.match(/\btaxa\s*([1-5])(?!\d)/);
  const unavailable = /boende:\s*ingen/.test(lower);
  const monthlyMatch = lower.match(/boende:\s*([\d\s]+)\s*kr\/manad/);
  const dailyMatch = lower.match(/boende:\s*[\d\s]+\s*kr\/manad\s*eller\s*([\d\s]+)\s*kr\/dygn/);
  const monthly = monthlyMatch ? Number(monthlyMatch[1].replace(/\s+/g, "")) : null;
  const daily = dailyMatch ? Number(dailyMatch[1].replace(/\s+/g, "")) : null;
  // Kräv explicit boende-uppgift så att handikapp- eller MC-platser aldrig får boendetext.
  if (unavailable || (monthly !== null && Number.isFinite(monthly)) || (daily !== null && Number.isFinite(daily))) {
    return {
      monthly: monthly !== null && Number.isFinite(monthly) ? monthly : null,
      daily: daily !== null && Number.isFinite(daily) ? daily : null,
      unavailable,
      tariff: tariffMatch ? Number(tariffMatch[1]) as TariffId : null,
    };
  }
  return null;
}

function isResidentPermitPlace(place: ParkingPlace) {
  if (place.kind === "street" && ((place.disabledSpaces ?? 0) > 0 || (place.mcSpaces ?? 0) > 0)) return false;
  const permit = residentPermitOf(place.priceText);
  return !!permit && !permit.unavailable;
}

function officialDistrictOf(place: ParkingPlace) {
  return place.area.replace(/^stockholms stad\s*·\s*/i, "").trim() || place.area;
}

function formatFeeAmount(total: number) {
  const rounded = Math.round(total * 100) / 100;
  return `${rounded.toLocaleString(LOCALE, {
    minimumFractionDigits: Number.isInteger(rounded) ? 0 : 2,
    maximumFractionDigits: 2,
  })} ${lang === "en" ? "SEK" : "kr"}`;
}



function toLocalDateTimeInput(date: Date) {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function navigationLinks(lat: number, lng: number) {
  const destination = encodeURIComponent(`${lat},${lng}`);
  return {
    google: `https://www.google.com/maps/dir/?api=1&destination=${destination}&travelmode=driving&dir_action=navigate`,
    apple: `https://maps.apple.com/?daddr=${destination}&dirflg=d`,
    waze: `https://waze.com/ul?ll=${destination}&navigate=yes`,
  };
}

function openExternalUrl(url: string) {
  // På webben en ny flik, i den inbyggda appen systemets webbläsare – så att appens
  // eget fönster inte kappas av Google Maps, Apple Maps eller Waze.
  void openNativeUrl(url);
}

function evMaxPower(place: ParkingPlace) {
  return maxPowerKw(place.evConnections, place.evMaxKw);
}

function evPriceSortRank(place: ParkingPlace, now: Date): number {
  if (!hasEvCharging(place)) return 99999;
  const info = resolvePriceNow(place, now);
  if (info.evPriceFree) return 0;
  if (info.evPriceIncluded) return 5;
  if (!info.evPriceKnown) return 99999;
  const match = /(\d+(?:[.,]\d+)?)/.exec(info.evPriceSv ?? "");
  const amount = match ? Number(match[1].replace(",", ".")) : 0;
  return 10 + (Number.isFinite(amount) ? amount : 0);
}

function evOperatorForName(name: string): EvOperator | null {
  const text = normalize(name);
  if (text.includes("vattenfall") || text.includes("incharge")) return EV_OPERATOR_APPS.incharge;
  if (/(^|[^a-z])(e\.?on|edri)([^a-z]|$)/.test(text)) return EV_OPERATOR_APPS.edri;
  if (text.includes("circle k") || text.includes("circlek")) return EV_OPERATOR_APPS.circlek;
  if (/(^|[^a-z0-9])okq8([^a-z0-9]|$)/.test(text)) return EV_OPERATOR_APPS.okq8;
  if (/\brecharge\b/.test(text)) return EV_OPERATOR_APPS.recharge;
  if (/(^|[^a-z0-9])mer([^a-z0-9]|$)/.test(text)) return EV_OPERATOR_APPS.mer;
  if (text.includes("tesla")) return EV_OPERATOR_APPS.tesla;
  if (text.includes("ionity")) return EV_OPERATOR_APPS.ionity;
  if (text.includes("fastned")) return EV_OPERATOR_APPS.fastned;
  return null;
}



function placeColor(place: ParkingPlace) {
  if (place.kind === "garage") {
    return isTariffId(place.tariff) ? TARIFFS[place.tariff].color : "#172536";
  }
  if (hasEvCharging(place)) return "#7c3aed";
  if (place.kind === "street" && (place.disabledSpaces ?? 0) > 0) return "#2563eb";
  if (place.kind === "street" && (place.mcSpaces ?? 0) > 0) return "#d97706";
  // Motstridiga priskällor: nålen får varken gratisfärg eller en säker taxafärg.
  if (place.priceConflict) return "#64748b";
  if (place.free) return "#16a36f";
  return isTariffId(place.tariff) ? TARIFFS[place.tariff].color : "#172536";
}

// Föreskrivna taxor beskrivs ibland med en hel mening i källan, t.ex.
// "Taxa enligt Stockholms stad: taxa 11: Vardagar utom vardag före sön- och helgdag … 13,75 kr/tim."
// I en listrad behövs bara beloppet, så det första kr/tim-priset plockas ut. Hela föreskriften
// står kvar oförkortad i platskortet.
const PRICE_IN_TEXT = /(\d{1,3}(?:[.,]\d{1,2})?)\s*kr\s*\/\s*tim/i;

function compactPriceText(text: string, english = false) {
  const price = PRICE_IN_TEXT.exec(text);
  if (price) return english ? `${price[1]} SEK/h` : `${price[1]} kr/tim`;
  if (english) return text.length > 40 ? "Tariff per regulation" : localizePlaceSubtitle(text);
  return text.length > 40 ? "Taxa enligt föreskrift" : text;
}

function placeTariffLabel(place: ParkingPlace, english = false) {
  if (place.free) return english ? "Free" : "Avgiftsfri";
  // Garage har ingen gatutaxa. Utan eget pris visas Pris okänt i stället för en påhittad taxa.
  if (place.kind === "garage") {
    const info = resolvePriceNow(place, new Date());
    if (info.status === "unknown") return english ? "Price unknown" : "Pris okänt";
    if (PRICE_IN_TEXT.test(place.priceText ?? "")) return compactPriceText(place.priceText, english);
    return english ? info.labelEn : info.labelSv;
  }
  if (isTariffId(place.tariff)) return english ? `Tariff ${place.tariff}` : `Taxa ${place.tariff}`;
  return compactPriceText(place.priceText, english);
}

// Timpris för sparad bil även när platsen saknar taxa 1–5 (t.ex. p-hus med timtaxa).
function hourlyRateForPlace(place: ParkingPlace, now: Date): number | null {
  if (isTariffId(place.tariff)) return null;
  const visitorHour = place.visitorPrices?.find((p) => p.unit === "hour" && p.amount > 0);
  if (visitorHour) return visitorHour.amount;
  const price = resolvePriceNow(place, now);
  if (price.unit === "hour" && price.amountNowKr != null && price.amountNowKr > 0) return price.amountNowKr;
  const match = /(?:^|[\s(])(\d+(?:[.,]\d+)?)\s*(?:kr|SEK)\s*\/\s*tim\b/i.exec(place.priceText);
  if (match) {
    const value = Number(match[1].replace(",", "."));
    if (Number.isFinite(value) && value > 0) return value;
  }
  return null;
}

// Etiketten beskriver i första hand vad platsen är. Ett garage med laddstolpar är
// fortfarande ett garage – laddningen visas som ett tillägg i stället.
function placeKindLabel(place: ParkingPlace, english = false) {
  if (place.kind === "garage") {
    if (hasEvCharging(place)) return english ? "Parking garage · Charging" : "Parkeringsgarage · Laddplats";
    const extras: string[] = [];
    if ((place.disabledSpaces ?? 0) > 0) extras.push(english ? `${place.disabledSpaces} disabled space${place.disabledSpaces === 1 ? "" : "s"}` : `${place.disabledSpaces} PRH-plats${place.disabledSpaces === 1 ? "" : "er"}`);
    if ((place.mcSpaces ?? 0) > 0) extras.push(english ? `${place.mcSpaces} MC space${place.mcSpaces === 1 ? "" : "s"}` : `${place.mcSpaces} MC-plats${place.mcSpaces === 1 ? "" : "er"}`);
    return extras.length > 0 ? `${english ? "Parking garage" : "Parkeringsgarage"} · ${extras.join(" · ")}` : (english ? "Parking garage" : "Parkeringsgarage");
  }
  const amenity = hasEvCharging(place)
    ? (english ? "Charging" : "Laddplats")
    : place.kind === "street" && (place.disabledSpaces ?? 0) > 0
      ? (english ? "Disabled parking" : "Rörelsehindrade")
      : place.kind === "street" && (place.mcSpaces ?? 0) > 0
        ? (english ? "Motorcycle parking" : "MC-parkering")
        : null;
  if (amenity) return amenity;
  if (place.kind === "surface") return english ? "Surface parking" : "Markparkering";
  return english ? "Street parking" : "Gatuparkering";
}

// Rubrik och underrad i listor. För gatuföreskrifter är gatunamnet det användaren söker –
// föreskriftstypen hör hemma på den mindre raden. Rå data och versaler tvättas här så
// att listan, platskortet och språkbytet alltid visar samma läsbara text.
function localizePlaceSubtitle(value: string): string {
  let text = value
    .replace(/\bP[-\s]?Avgift,?\s*boende\b/gi, "Boendeparkering, avgift")
    .replace(/\bAvgift,?\s*boende\b/gi, "Boendeparkering, avgift")
    .replace(/\bP[-\s]?avgift,?\s*endast\s+bes[oö]k\b/gi, "Besöksparkering, avgift")
    .replace(/\bSTOCKHOLM\b/g, "Stockholm")
    .replace(/\bTyp\s*2\s+uttag\b/gi, "Typ 2 (uttag)")
    .replace(/\s*\((?:adress saknas i kartdata|address missing in map data)\)\s*/gi, " ");
  if (lang === "en") {
    text = text
      .replace(/\bBoendeparkering, avgift\b/gi, "Resident parking, fee")
      .replace(/\bBesöksparkering, avgift\b/gi, "Visitor parking only, fee")
      .replace(/\bAvgiftsfri parkering\b/gi, "Free parking")
      .replace(/\bHandikappsparkering\b/gi, "Disabled parking")
      .replace(/\bReserverad p-plats motorcykel endast besök\b/gi, "Reserved motorcycle parking, visitors only")
      .replace(/\bReserverad p-plats motorcykel boende\b/gi, "Reserved motorcycle parking, residents")
      .replace(/\bReserverad p-plats motorcykel\b/gi, "Reserved motorcycle parking")
      .replace(/\bReserverad p-plats personbil\b/gi, "Reserved car parking")
      .replace(/\bReserverad p-plats rörelsehindrad\b/gi, "Reserved disabled parking")
      .replace(/\bReserverad p-plats\b/gi, "Reserved parking space")
      .replace(/\bEndast rörelsehindrade\b/gi, "Disabled parking only")
      .replace(/\bDisabled Only\b/gi, "Disabled parking only")
      .replace(/\bStockholms stad\b/g, "City of Stockholm")
      .replace(/\bParkeringsgarage\b/gi, "Parking garage")
      .replace(/\bGatuparkering\b/gi, "Street parking")
      .replace(/Stationsparkering \(markparkering\)/gi, "Station parking (surface parking)")
      .replace(/\bStationsparkering\b/gi, "Station parking")
      .replace(/\bInfartsparkering\b/gi, "Park-and-ride")
      .replace(/\bMarkparkering\b/gi, "Surface parking")
      .replace(/\bLaddplats\b/gi, "Charging")
      .replace(/\bVardag före sön- och helgdag\b/gi, "Day before Sunday/public holiday")
      .replace(/\bSön- och helgdagar\b/gi, "Sundays and public holidays")
      .replace(/\bAlla dagar\b/gi, "All days")
      .replace(/\bVardagar\b/gi, "Weekdays")
      .replace(/\bLördagar\b/gi, "Saturdays")
      .replace(/\bÖvrig tid\b/gi, "Other hours")
      .replace(/\bGratis just nu\b/gi, "Free now")
      .replace(/\bGratis\b/gi, "Free")
      .replace(/\bPris okänt\b/gi, "Price unknown")
      .replace(/\bLaddpris okänt\b/gi, "Charging price unknown")
      .replace(/\bjust nu\b/gi, "now")
      .replace(/\bkr\/tim\b/gi, "SEK/h")
      .replace(/\bkr\/månad\b/gi, "SEK/month")
      .replace(/\bkr\/dygn\b/gi, "SEK/24 h")
      .replace(/\bTaxa\b/g, "Tariff");
  }
  return text.replace(/\s+/g, " ").trim();
}

function placeListCopy(place: ParkingPlace) {
  const street = stripMissingAddressNote(place.address.trim());
  const rawArea = normalizeTownCase(place.area.trim() || "Stockholm");
  const isStreetAddress = street.length > 0 && !/^-?\d+(\.\d+)?,\s*-?\d+(\.\d+)?$/.test(street);
  const isOfficialRule = place.source === "stockholm-open-data";
  const name = stripMissingAddressNote(place.name);
  if (isStreetAddress && (isOfficialRule || name === street)) {
    const detailSource = place.typeLabel
      ? normalizeRuleTypeLabel(place.typeLabel)
      : (isOfficialRule ? rawArea : `${street} · ${rawArea}`);
    return { heading: street, detail: localizePlaceSubtitle(detailSource) };
  }
  // Platser utan adress i kartdata visar sitt namn och område. Den interna texten
  // "Stockholm (adress saknas i kartdata)" ska aldrig stå som rad i listan.
  const missingAddress = /adress saknas|address missing/i.test(place.address);
  if (missingAddress) {
    return { heading: name, detail: localizePlaceSubtitle(rawArea) };
  }
  return { heading: name, detail: localizePlaceSubtitle(`${street} · ${rawArea}`) };
}

// Platskortets underrad: lägg bara till området när raden inte redan innehåller det,
// och översätt området på samma sätt som listan (annars läcker svenska i engelskt läge).
function placeSheetDetail(place: ParkingPlace) {
  const copy = placeListCopy(place);
  const rawArea = normalizeTownCase(place.area.trim() || "Stockholm");
  const area = localizePlaceSubtitle(rawArea);
  const hasArea = copy.detail.toLowerCase().includes(area.toLowerCase())
    || copy.detail.toLowerCase().includes(rawArea.toLowerCase());
  return { ...copy, detail: hasArea ? copy.detail : `${copy.detail}, ${area}` };
}

function formatClock(date: Date) {
  return date.toLocaleTimeString(LOCALE, { hour: "2-digit", minute: "2-digit" });
}

function formatDuration(ms: number) {
  const totalMinutes = Math.max(0, Math.round(ms / 60_000));
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  const hourUnit = lang === "en" ? "h" : "tim";
  if (hours === 0) return `${minutes} min`;
  if (minutes === 0) return `${hours} ${hourUnit}`;
  return `${hours} ${hourUnit} ${minutes} min`;
}

// Svensk parkeringsskiva som ikon: blå skiva med ankomstfönster och P. En klocka säger
// "tid", men skivan är den symbol föraren känner igen vid P-skiveknappen.
function ParkingDiscIcon({ size = 20 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <rect x="4.4" y="1.4" width="15.2" height="21.2" rx="2.6" fill="#1d64c4" />
      <path d="M10 2.7h4l-2 4z" fill="#ffffff" />
      <path d="M7.4 13a4.6 4.6 0 0 1 9.2 0z" fill="#f4f7fb" />
      <circle cx="12" cy="11.4" r="0.9" fill="#1d64c4" />
      <rect x="7.6" y="15" width="8.8" height="6" rx="1.5" fill="#ffffff" />
      <text x="12" y="19.9" textAnchor="middle" fontSize="6.1" fontWeight="700" fill="#1d64c4" fontFamily="Verdana, Arial, sans-serif">P</text>
    </svg>
  );
}

function parkingIcon(place: ParkingPlace, selected: boolean, forceEv = false) {
  // I elbilsläget visas bara platser med laddning (filtret garanterar det) och då alltid som E,
  // så garageikoner (G) aldrig ser ut att höra till en annan kategori.
  const isGarage = place.kind === "garage" && !forceEv;
  const isEv = forceEv || hasEvCharging(place);
  const isDisabled = place.kind === "street" && (place.disabledSpaces ?? 0) > 0;
  const isMc = place.kind === "street" && (place.mcSpaces ?? 0) > 0;
  const color = forceEv ? "#7c3aed" : placeColor(place);
  // Garage får alltid G (aldrig H även om det finns PRH-platser i garaget).
  const letter = isGarage ? "G" : isEv ? "E" : isDisabled ? "H" : isMc ? "M" : "P";
  return {
    className: "parking-marker-wrap",
    html: `<div class="parking-marker${selected ? " is-selected" : ""}" style="--marker-color:${color}"><span>${letter}</span></div>`,
  };
}

const GENERIC_PLACE_NAMES = new Set([
  "parkering", "markparkering", "gatuparkering", "parkeringsgarage", "laddstation",
  "mc-parkering", "parkering for rorelsehindrade", "parkering för rörelsehindrade",
]);

// Lägre siffra = viktigare markör. Används för att begränsa antalet markörer när
// källorna bidrar med tusentals anonyma gatuparkeringsrader.
function markerPriority(place: ParkingPlace) {
  if (place.source === "local") return 0;
  if (place.kind === "garage") return 1;
  // Enskilda föreskriftsrader beskriver korta gatusnuttar och blir för många att visa
  // i utzoomat läge – de är fullt synliga från zoom 14 och i alla aktiva filter.
  if (place.source !== "stockholm-open-data" && !GENERIC_PLACE_NAMES.has(normalize(place.name)) && place.name.length > 3) return 2;
  return 3;
}

function userIcon() {
  return {
    className: "user-marker-wrap",
    html: '<div class="user-marker"><div></div></div>',
  };
}

// Körlägets zoom ("höjden") sparas så att den ligger kvar tills användaren ändrar den själv.
const DRIVING_ZOOM_KEY = "parksthlm-driving-zoom";
const DEFAULT_DRIVING_ZOOM = 17;

function readDrivingZoom() {
  const stored = Number(localStorage.getItem(DRIVING_ZOOM_KEY));
  return Number.isFinite(stored) && stored >= 10 && stored <= 19 ? stored : DEFAULT_DRIVING_ZOOM;
}

// Bäring i grader (0 = norr, medurs) mellan två positioner. Används när GPS:en inte
// rapporterar någon heading – då räknas riktningen fram från rörelsen i stället.
function bearingBetween(from: LatLng, to: LatLng) {
  const toRad = (value: number) => (value * Math.PI) / 180;
  const toDeg = (value: number) => (value * 180) / Math.PI;
  const dLng = toRad(to[1] - from[1]);
  const lat1 = toRad(from[0]);
  const lat2 = toRad(to[0]);
  const y = Math.sin(dLng) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

// Modern bilmarkör för körläget: en blå badge med vit bil i fågelperspektiv som pekar
// uppåt, roterad med --car-heading så nosen alltid visar färdriktningen. Hela märket
// roteras (inte bara bilen) så att även noskilen följer med.
const DRIVING_CAR_GLYPH = `<svg class="driving-car-glyph" viewBox="0 0 32 48" aria-hidden="true"><g fill="currentColor"><rect x="6" y="3" width="20" height="42" rx="7"/><rect x="6" y="3" width="20" height="42" rx="7" fill="none" stroke="rgba(0,0,0,0.18)" stroke-width="1"/></g><g fill="#1266ee"><rect x="10" y="14" width="12" height="7" rx="2"/><rect x="10.5" y="26" width="11" height="6" rx="2"/></g><g fill="#0b3f9e" opacity="0.55"><rect x="10" y="14" width="12" height="2.4" rx="1.2"/></g></svg>`;

function drivingCarIcon(heading: number) {
  const safeHeading = Number.isFinite(heading) ? ((heading % 360) + 360) % 360 : 0;
  return {
    className: "driving-car-wrap",
    html: `<div class="driving-car-marker" style="--car-heading:${safeHeading.toFixed(1)}deg"><span class="driving-car-halo"></span><span class="driving-car-nose"></span><span class="driving-car-body">${DRIVING_CAR_GLYPH}</span></div>`,
  };
}

function formatDistance(km: number, english = lang === "en") {
  return formatRefDistance(km, english);
}

// Bilen ritas som en riktig bil (lucides "car", samma form som ikonerna i gränssnittet)
// i stället för en emoji – emojin blev en vit klump när den färgades om i liten storlek.
const PARKED_CAR_GLYPH = `<svg class="parked-car-glyph" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 17h2c.6 0 1-.4 1-1v-3c0-.9-.7-1.7-1.5-1.9C18.7 10.6 16 10 16 10s-1.3-1.4-2.2-2.3c-.5-.4-1.1-.7-1.8-.7H5c-.6 0-1.1.4-1.4.9l-1.4 2.9A3.7 3.7 0 0 0 2 12v4c0 .6.4 1 1 1h2"/><circle cx="7" cy="17" r="2"/><path d="M9 17h6"/><circle cx="17" cy="17" r="2"/></svg>`;

// Den parkerade bilen ska gå att hitta direkt i ett hav av blå P-markörer. Därför egen
// färg (amber) i stället för kartans blå, större ring, mjuk glöd runt om och en etikett
// med avståndet från dig. Se .parked-car-marker i index.css – storlek och ankarpunkt
// (nålen längst ner) hänger ihop med måtten där.
function parkedCarIcon(distanceLabel?: string) {
  return {
    className: "parked-car-marker-wrap",
    html: `<div class="parked-car-marker">
      <span class="parked-car-glow"></span>
      <span class="parked-car-pin">${PARKED_CAR_GLYPH}</span>
      <b>MIN BIL${distanceLabel ? `<em>${escapeHtml(distanceLabel)}</em>` : ""}</b>
    </div>`,
  };
}

function formatRouteDistance(meters: number) {
  return meters < 1000 ? `${Math.max(10, Math.round(meters / 10) * 10)} m` : `${(meters / 1000).toFixed(1).replace(".", ",")} km`;
}

// Märkesloggor (Google Maps / Waze) så att man känner igen apparna i valet. Banor från Simple Icons (CC0).
function GoogleMapsLogo() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path fill="#FBBC04" d="M19.527 4.799c1.212 2.608.937 5.678-.405 8.173-1.101 2.047-2.744 3.74-4.098 5.614-.619.858-1.244 1.75-1.669 2.727-.141.325-.263.658-.383.992-.121.333-.224.673-.34 1.008-.109.314-.236.684-.627.687h-.007c-.466-.001-.579-.53-.695-.887-.284-.874-.581-1.713-1.019-2.525-.51-.944-1.145-1.817-1.79-2.671L19.527 4.799z" />
      <path fill="#34A853" d="M8.545 7.705l-3.959 4.707c.724 1.54 1.821 2.863 2.871 4.18.247.31.494.622.737.936l4.984-5.925-.029.01c-1.741.601-3.691-.291-4.392-1.987a3.377 3.377 0 0 1-.209-.716c-.063-.437-.077-.761-.004-1.198l.001-.007z" />
      <path fill="#1A73E8" d="M5.492 3.149l-.003.004c-1.947 2.466-2.281 5.88-1.117 8.77l4.785-5.689-.058-.05-3.607-3.035z" />
      <path fill="#EA4335" d="M14.661.436l-3.838 4.563a.295.295 0 0 1 .027-.01c1.6-.551 3.403.15 4.22 1.626.176.319.323.683.377 1.045.068.446.085.773.012 1.22l-.003.016 3.836-4.561A8.382 8.382 0 0 0 14.67.439l-.009-.003z" />
      <path fill="#4285F4" d="M9.466 5.868L14.162.285l-.047-.012A8.31 8.31 0 0 0 11.986 0a8.439 8.439 0 0 0-6.169 2.766l-.016.018 3.665 3.084z" />
    </svg>
  );
}

function AppleMapsLogo() {
  return (
    <svg viewBox="0 0 100 100" aria-hidden="true">
      <defs><clipPath id="am-clip"><rect width="100" height="100" rx="22" /></clipPath></defs>
      <g clipPath="url(#am-clip)">
        <rect width="100" height="100" fill="#f2efe6" />
        <path d="M0 0h58L0 62z" fill="#a8dd8f" />
        <path d="M100 38v62H34z" fill="#7cc4f2" />
        <path d="M-5 78L78-5l12 12L7 90z" fill="#fff" />
        <path d="M18 100L100 18v10L28 100z" fill="#f7c948" />
        <path d="M52 22l22 54-22-12-22 12z" fill="#1c8af7" stroke="#fff" strokeWidth="5" strokeLinejoin="round" />
      </g>
    </svg>
  );
}

function WazeLogo() {
  return <img src={wazeLogo} alt="" width={58} height={58} draggable={false} />;
}

function navigationInstruction(type?: string, modifier?: string, name?: string, exit?: number) {
  const road = name ? ` på ${name}` : "";
  const direction = modifier === "left" ? "vänster" : modifier === "right" ? "höger" : modifier === "slight left" ? "svagt vänster" : modifier === "slight right" ? "svagt höger" : modifier === "sharp left" ? "skarpt vänster" : modifier === "sharp right" ? "skarpt höger" : "rakt fram";
  if (type === "depart") return name ? `Kör ut på ${name}` : "Starta körningen";
  if (type === "arrive") return "Du är framme vid parkeringen";
  if (type === "roundabout" || type === "rotary") return exit ? `Ta avfart ${exit} i rondellen${road}` : `Kör in i rondellen${road}`;
  if (type === "merge") return `Foga in${road}`;
  if (type === "fork") return `Håll ${direction}${road}`;
  if (type === "continue" || type === "new name") return name ? `Fortsätt på ${name}` : "Fortsätt rakt fram";
  if (type === "turn" || type === "end") return `Sväng ${direction}${road}`;
  return name ? `Fortsätt på ${name}` : "Fortsätt på vägen";
}

function routeProgress(position: LatLng, positions: LatLng[]) {
  let nearestIndex = 0;
  let nearestMeters = Number.POSITIVE_INFINITY;
  positions.forEach((routePosition, index) => {
    const meters = distanceKm(position, routePosition) * 1000;
    if (meters < nearestMeters) {
      nearestMeters = meters;
      nearestIndex = index;
    }
  });
  let remainingMeters = nearestMeters;
  for (let index = nearestIndex; index < positions.length - 1; index += 1) {
    remainingMeters += distanceKm(positions[index], positions[index + 1]) * 1000;
  }
  return { nearestMeters, remainingMeters };
}

function parseOsmSocketTags(tags: Record<string, string>): EvConnection[] | undefined {
  const connections = parseOsmEvSockets(tags);
  return connections.length > 0 ? connections : undefined;
}

function parseOsmMaxHeight(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const match = /(\d+(?:[.,]\d+)?)/.exec(raw);
  if (!match) return undefined;
  const value = Number(match[1].replace(",", "."));
  return Number.isFinite(value) && value >= 1.2 && value <= 6 ? value : undefined;
}

function parseOsmParking(payload: unknown): ParkingPlace[] {
  if (!payload || typeof payload !== "object" || !("elements" in payload)) return [];
  const elements = (payload as { elements?: Array<Record<string, unknown>> }).elements;
  if (!Array.isArray(elements)) return [];
  const parsedAt = new Date().toISOString();

  return elements.flatMap((element): ParkingPlace[] => {
    const tags = (element.tags || {}) as Record<string, string>;
    if (NON_PUBLIC_OSM_ACCESS.has(tags.access)) return [];
    const center = element.center as { lat?: number; lon?: number } | undefined;
    const lat = Number(element.lat ?? center?.lat);
    const lng = Number(element.lon ?? center?.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return [];

    if (isTestOrJunkPlace(tags.name ?? "", tags.operator)) return [];

    const isDisabledSpace = tags.amenity === "parking_space" && ["yes", "designated"].includes(tags.disabled);
    const isMotorcycleSpace = tags.amenity === "parking_space" && ["yes", "designated", "only"].includes(tags.motorcycle);
    const isChargingStation = tags.amenity === "charging_station";

    const parkingTag = tags.parking || "surface";
    const kind = ["underground", "multi-storey", "garage", "sheds"].includes(parkingTag) || tags.building === "parking"
      ? "garage"
      : parkingTag === "street_side" || parkingTag === "lane"
        ? "street"
        : "surface";
    const free = tags.fee === "no";
    const area = fixKnownTypos(tags["addr:suburb"] || tags["addr:city"] || "Stockholm");
    const streetAddress = [tags["addr:street"], tags["addr:housenumber"]].filter(Boolean).join(" ");
    const address = sanitizeAddress(streetAddress || tags.description, area);
    const evConnectionsVal = isChargingStation ? parseOsmSocketTags(tags) : undefined;
    // Antal uttag kommer bara från riktiga uttagstaggar – aldrig från parkeringskapacitet.
    const evSpacesVal = evConnectionsVal && evConnectionsVal.length > 0
      ? evConnectionsVal.reduce((sum, c) => sum + Math.max(1, c.quantity || 1), 0)
      : undefined;
    const name = isDisabledSpace
      ? "Parkering för rörelsehindrade"
      : isMotorcycleSpace
        ? "MC-parkering"
        : sanitizePlaceName(tags.name, tags.operator, address, area, isChargingStation ? "surface" : kind, evSpacesVal);

    const restrictedByAccess = tags.access === "customers" || tags.access === "visitors" || isRestrictedAccessText(`${tags.name ?? ""} ${tags.operator ?? ""} ${tags.description ?? ""}`);

    const paymentTags: string[] = [];
    if (tags["payment:easypark"] === "yes") paymentTags.push("easypark");
    if (tags["payment:parkster"] === "yes") paymentTags.push("parkster");
    if (tags["payment:epark"] === "yes") paymentTags.push("epark");
    if (tags["payment:mobill"] === "yes") paymentTags.push("mobill");
    const appTag = (tags["payment:app"] ?? "").toLowerCase();
    for (const candidate of ["easypark", "parkster", "epark", "mobill", "aimo", "apcoa"]) {
      if (appTag.includes(candidate) && !paymentTags.includes(candidate)) paymentTags.push(candidate);
    }
    const disabledSpacesVal = (() => {
      if (isDisabledSpace) return 1;
      const capDisabled = Number(tags["capacity:disabled"]);
      if (Number.isFinite(capDisabled)) return capDisabled;
      const disabledCap = Number(tags["disabled:capacity"]);
      if (Number.isFinite(disabledCap)) return disabledCap;
      if (tags.disabled === "yes" || tags.disabled === "designated") return 1;
      return undefined;
    })();
    const mcSpacesVal = isMotorcycleSpace
      ? 1
      : Number.isFinite(Number(tags["capacity:motorcycle"]))
        ? Number(tags["capacity:motorcycle"])
        : ["yes", "designated", "only"].includes(tags.motorcycle)
          ? Number(tags.capacity) || 1
          : undefined;

    const translatedCharge = tags.charge ? translateEvUsageCost(tags.charge, false).priceText : "";
    return [{
      id: `osm-${String(element.type)}-${String(element.id)}`,
      name,
      address,
      area,
      lat,
      lng,
      kind: isChargingStation ? "surface" : kind,
      tariff: null,
      free,
      verifiedFree: false,
      maxMinutes: parseOsmMaxstay(tags.maxstay),
      maxHeightM: parseOsmMaxHeight(tags.maxheight),
      priceText: free ? "Avgiftsfri enligt OpenStreetMap (ej verifierad)" : translatedCharge || (tags.fee === "yes" ? "Avgift enligt OpenStreetMap" : "Pris ej verifierat"),
      note: isDisabledSpace
        ? "Handikapparkering enligt OpenStreetMap. Gällande regler skyltas på plats."
        : isMotorcycleSpace
          ? "MC-parkering enligt OpenStreetMap. Kontrollera skyltning och fordonsslag på plats."
          : isChargingStation
            ? "Laddstation enligt OpenStreetMap. Ladd- och parkeringsavgift verifieras inte av denna källa."
            : free
              ? "Markerad som avgiftsfri i OpenStreetMap (ej verifierad mot stadens föreskrifter). Kontrollera alltid skyltningen på plats."
              : "Pris saknas eller är osäkert i OpenStreetMap. Kontrollera infart eller skyltning på plats.",
      // OSM-garages kapacitet kan avse flera garage och ändras mellan källor – visa den inte.
      // Laddstationers capacity är uttag, inte parkeringsplatser.
      spaces: !isChargingStation && kind !== "garage" && Number.isFinite(Number(tags.capacity)) ? Number(tags.capacity) : undefined,
      disabledSpaces: disabledSpacesVal,
      mcSpaces: mcSpacesVal,
      evSpaces: evSpacesVal,
      evCharging: isChargingStation || undefined,
      evUsageCost: isChargingStation && tags.charge ? tags.charge : undefined,
      evConnections: evConnectionsVal,
      evMaxKw: evConnectionsVal ? maxPowerKw(evConnectionsVal) : undefined,
      operator: fixKnownTypos(tags.operator || tags.brand || "") || undefined,
      paymentTags: paymentTags.length > 0 ? paymentTags : undefined,
      accessRestricted: restrictedByAccess || undefined,
      accessReason: tags.access === "customers" ? "Endast kunder enligt OpenStreetMap" : restrictedByAccess ? "Begränsad åtkomst enligt kartdata" : undefined,
      sourceLabel: "OpenStreetMap",
      source: "osm",
      updatedAt: parsedAt,
    }];
  });
}

type ApiFacility = {
  Name?: string;
  Namn?: string;
  Adress?: string;
  AdressLatitud?: number;
  AdressLongitud?: number;
  Anlaggningstyp?: string;
  AntalBesokPlatser?: number;
  AntalBesokPlatserRorelsehindrad?: number;
  AntalBesokPlatserMc?: number;
  AntalLaddplatserBesokBil?: number;
  AntalLaddplatserBesokMc?: number;
  GeografisktOmrade?: string;
  Omrade?: string;
  Besokstaxa?: { Galler?: string; Taxa?: number; Tidsenhet?: string };
  BesokstaxaCollection?: Array<{ Galler?: string; Taxa?: number; Tidsenhet?: string; ParkeringsTypNamn?: string }>;
};

type StockholmParkingFacility = {
  id?: string;
  name?: string;
  url?: string;
  location?: { address?: string; areaCode?: string; position?: { latitude?: number; longitude?: number } };
  visitorTaxes?: Array<{ tax?: number; timeUnit?: string; active?: string; parkingTypeName?: string }>;
  facilityType?: string;
  features?: {
    totalVisitorSpace?: number;
    totalDisabledSpaces?: number;
    totalMcVisitorSpaces?: number;
    loadingSpacesCarVisitors?: number;
    fastLoadingSpaces?: number;
  };
  isVisit?: boolean;
  isGarage?: boolean;
  isSurfaceParking?: boolean;
  facilityNumber?: string;
};

type ApiVisitorTax = { tax?: number; timeUnit?: string; active?: string; parkingTypeName?: string; note?: string | null };

function parseApiActive(active: string | undefined): Pick<VisitorPrice, "days" | "startHour" | "endHour"> {
  if (!active) return { days: "all" };
  const lower = active.toLowerCase();
  let days: VisitorPrice["days"] = "all";
  if (/mån\s*-\s*fre|man\s*-\s*fre|vardag/.test(lower)) days = "weekday";
  else if (/lör\s*-\s*sön|lor\s*-\s*son|helg|lördag|söndag/.test(lower)) days = "weekend";
  const timeMatch = /(\d{1,2}):?(\d{2})\s*[-–]\s*(\d{1,2}):?(\d{2})/.exec(active);
  if (!timeMatch) return { days };
  const startHour = Number(timeMatch[1]) + Number(timeMatch[2]) / 60;
  const endHour = Number(timeMatch[3]) + Number(timeMatch[4]) / 60;
  if (startHour === 0 && endHour === 24) return { days };
  if (!Number.isFinite(startHour) || !Number.isFinite(endHour)) return { days };
  return { days, startHour, endHour };
}

// Öppna data kan skriva tider som 1900-0100. Visa dem som 19:00–01:00.
function cleanActiveTime(text: string | undefined): string {
  return (text ?? "").replace(/\b(\d{2})(\d{2})\s*[-–]\s*(\d{2})(\d{2})\b/g, "$1:$2–$3:$4");
}

function apiPriceKind(timeUnit: string | undefined): { unit: VisitorPrice["unit"]; nameEn: string } | null {
  const norm = normalize(timeUnit ?? "").replace(/\s+/g, "");
  if (!norm) return null;
  if (/^tim(me)?$/.test(norm)) return { unit: "hour", nameEn: "Visitor parking" };
  if (/^kvall$/.test(norm)) return { unit: "evening", nameEn: "Evening parking" };
  if (/^natt$/.test(norm)) return { unit: "night", nameEn: "Night parking" };
  if (/^(24timmar|dygn)$/.test(norm)) return { unit: "day", nameEn: "24-hour parking" };
  // "1:a timmen därefter" och "2 timmar därefter" är trappstegspriser – de visas i noten.
  return null;
}

function parseApiVisitorPrices(taxes: ApiVisitorTax[] | undefined): VisitorPrice[] {
  const products: VisitorPrice[] = [];
  for (const entry of taxes ?? []) {
    const amount = Number(entry.tax);
    if (!Number.isFinite(amount)) continue;
    const kind = apiPriceKind(entry.timeUnit);
    if (!kind) continue;
    const nameSv = entry.parkingTypeName?.trim() || (kind.unit === "hour" ? "Besöksparkering" : kind.unit === "evening" ? "Kvällsparkering" : kind.unit === "night" ? "Nattparkering" : "Dygnsparkering");
    const nameEn = /^(Besöksparkering)$/i.test(nameSv) ? "Visitor parking"
      : /^(Kvällsparkering)$/i.test(nameSv) ? "Evening parking"
        : /^(Nattparkering)$/i.test(nameSv) ? "Night parking"
          : /^(Dygnsparkering)$/i.test(nameSv) ? "24-hour parking"
            : /^(Boendeparkering)$/i.test(nameSv) ? "Resident parking"
              : /^(Laddning|laddavgift)$/i.test(nameSv) ? "Charging"
                : nameSv;
    const active = parseApiActive(entry.active);
    products.push({
      nameSv,
      nameEn,
      amount,
      unit: kind.unit,
      days: active.days,
      startHour: active.startHour,
      endHour: active.endHour,
      activeText: cleanActiveTime(entry.active),
    });
  }
  return products;
}

function parseApiParking(payload: unknown): ParkingPlace[] {
  const parsedAt = new Date().toISOString();
  const currentFacilities = (payload as { Hits?: StockholmParkingFacility[] } | null)?.Hits;
  if (Array.isArray(currentFacilities)) {
    return currentFacilities.flatMap((facility): ParkingPlace[] => {
      const lat = Number(facility.location?.position?.latitude);
      const lng = Number(facility.location?.position?.longitude);
      if (!facility.name || facility.isVisit === false || !Number.isFinite(lat) || !Number.isFinite(lng)) return [];
      const taxes = (facility.visitorTaxes ?? []).filter((entry) => Number.isFinite(Number(entry.tax))) as ApiVisitorTax[];
      // Separera strikt: (1) förhyrd/privat laddning, (2) publik laddning (kWh), (3) MC, (4) boende, (5) besöksparkering bil.
      const isKwhTax = (entry: ApiVisitorTax) => /kwh/i.test(entry.timeUnit ?? "");
      const isReservedCharging = (entry: ApiVisitorTax) =>
        isKwhTax(entry) && /förhyrd|forhyrd|fasta platser|hemladdning|boendeladdning/i.test(entry.parkingTypeName ?? "");
      const privateEvTaxes = taxes.filter((entry) => isReservedCharging(entry));
      const evTaxes = taxes.filter((entry) => isKwhTax(entry) && !isReservedCharging(entry));
      const nonEvTaxes = taxes.filter((entry) => !isKwhTax(entry));
      const mcTaxes = nonEvTaxes.filter((entry) => /\bmc\b|motorcykel|motorcycle/i.test(entry.parkingTypeName ?? ""));
      const residentTaxes = nonEvTaxes.filter((entry) => /\bboende\b|resident/i.test(entry.parkingTypeName ?? ""));
      const carTaxes = nonEvTaxes.filter((entry) => !mcTaxes.includes(entry) && !residentTaxes.includes(entry));
      const visitorPrices = parseApiVisitorPrices(carTaxes);
      const basicHourly = visitorPrices.find((p) => p.unit === "hour" && p.days === "all" && p.startHour === undefined)
        ?? visitorPrices.find((p) => p.unit === "hour");
      const firstParkingTax = carTaxes[0];
      const free = carTaxes.length > 0 && carTaxes.every((entry) => Number(entry.tax) === 0);
      const priceText = free
        ? "Avgiftsfri enligt Stockholm Parkering"
        : basicHourly
          ? `${basicHourly.amount} kr/${basicHourly.unit === "hour" ? "tim" : basicHourly.unit === "evening" ? "kväll" : basicHourly.unit === "night" ? "natt" : "dygn"}`
          : firstParkingTax
            ? `${firstParkingTax.tax} kr/${firstParkingTax.timeUnit?.toLowerCase() ?? "timme"}`
            : privateEvTaxes.length > 0
              ? "Besökspris okänt (endast förhyrd laddtaxa rapporterad)"
              : "Pris ej rapporterat";
      const evPriceText = evTaxes.length > 0
        ? `${Number(evTaxes[0].tax)} kr/kWh`
        : undefined;
      const taxLine = (t: ApiVisitorTax) => {
        const unit = /^kwh$/i.test(t.timeUnit ?? "") ? "kWh" : (t.timeUnit?.toLowerCase() ?? "tim");
        return `${t.parkingTypeName || "Taxa"}: ${String(t.tax).replace(".", ",")} kr/${unit} (${t.active ? cleanActiveTime(t.active) : "se skylt"})`;
      };
      const publicTaxLines = taxes.filter((t) => !privateEvTaxes.includes(t)).slice(0, 10).map(taxLine);
      const privateEvNote = privateEvTaxes.map((t) => `${String(t.tax).replace(".", ",")} kr/kWh ${t.active ? cleanActiveTime(t.active) : "se skylt"}`);
      const noteParts = [
        publicTaxLines.length ? `Stockholm Parkering: ${publicTaxLines.join(" · ")}` : "",
        privateEvNote.length ? `Endast förhyrda laddplatser (gäller inte besöksparkering): ${privateEvNote.join(" · ")}` : "",
      ].filter(Boolean);
      const area = facility.location?.areaCode || "Stockholm";
      const address = sanitizeAddress(facility.location?.address, area);
      const kind: ParkingPlace["kind"] = facility.isGarage || normalize(facility.facilityType ?? "").includes("garage") ? "garage" : "surface";
      return [{
        id: `api-${facility.facilityNumber ?? facility.id ?? facility.name.replace(/\s+/g, "-")}`,
        name: sanitizePlaceName(facility.name, "Stockholm Parkering", address, area, kind),
        address,
        area,
        lat,
        lng,
        kind,
        tariff: null,
        free,
        verifiedFree: free,
        priceText,
        visitorPrices: visitorPrices.length > 0 ? visitorPrices : undefined,
        note: noteParts.length > 0
          ? `${noteParts.join(". ")}. Kontrollera skyltning på plats.`
          : "Pris saknas i Stockholm Parkerings aktuella data. Kontrollera skyltningen på plats.",
        spaces: facility.features?.totalVisitorSpace || undefined,
        disabledSpaces: facility.features?.totalDisabledSpaces || undefined,
        mcSpaces: facility.features?.totalMcVisitorSpaces || undefined,
        evCharging: evTaxes.length > 0 || undefined,
        evPriceText,
        operator: "Stockholm Parkering",
        facilityNumber: facility.facilityNumber || undefined,
        zoneCode: facility.facilityNumber || undefined,
        facilityUrl: facility.url ? `https://www.stockholmparkering.se${facility.url}` : undefined,
        sourceLabel: "Stockholm Parkering",
        source: "api",
        updatedAt: parsedAt,
      }];
    });
  }
  if (!Array.isArray(payload)) return [];
  return (payload as ApiFacility[]).flatMap((f): ParkingPlace[] => {
    const name = f.Namn ?? f.Name;
    if (!f.AdressLatitud || !f.AdressLongitud || !name) return [];
    const lat = Number(f.AdressLatitud);
    const lng = Number(f.AdressLongitud);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return [];

    const totalSpots = f.AntalBesokPlatser ?? 0;
    const kind: ParkingPlace["kind"] = normalize(f.Anlaggningstyp ?? "").includes("garage") ? "garage" : "surface";
    const allOldTaxes = f.BesokstaxaCollection ?? (f.Besokstaxa ? [f.Besokstaxa] : []);
    const tax = allOldTaxes.find((entry) => entry.Taxa != null && !/kwh/i.test(entry.Tidsenhet ?? ""));
    const free = tax?.Taxa === 0;
    const area = f.GeografisktOmrade || f.Omrade || "Stockholm";
    const address = sanitizeAddress(f.Adress, area);
    const priceText = free ? "Avgiftsfri enligt Stockholm Parkering" : tax ? `${tax.Taxa} kr/${tax.Tidsenhet?.toLowerCase() ?? "timme"}` : "Pris ej rapporterat";
    const evSpaces = (f.AntalLaddplatserBesokBil ?? 0) > 0 ? f.AntalLaddplatserBesokBil : undefined;

    return [{
      id: `api-${name.replace(/\s+/g, "-")}`,
      name: sanitizePlaceName(name, "Stockholm Parkering", address, area, kind, evSpaces),
      address,
      area,
      lat,
      lng,
      kind,
      tariff: null,
      free,
      priceText,
      note: tax
          ? `Taxa: ${tax.Galler ?? "Se skyltning"}. ${tax.Taxa} kr/${tax.Tidsenhet?.toLowerCase() ?? "tim"}.`
          : "Pris saknas i Stockholm Parkerings API. Kontrollera skyltningen på plats.",
      spaces: totalSpots > 0 ? totalSpots : undefined,
      disabledSpaces: (f.AntalBesokPlatserRorelsehindrad ?? 0) > 0 ? f.AntalBesokPlatserRorelsehindrad : undefined,
      mcSpaces: (f.AntalBesokPlatserMc ?? 0) > 0 ? f.AntalBesokPlatserMc : undefined,
      evSpaces,
      evCharging: evSpaces ? true : undefined,
      source: "api",
      sourceLabel: "Stockholm Parkering",
      updatedAt: parsedAt,
    }];
  });
}

type OcmPoi = {
  ID: number;
  AddressInfo: {
    Title?: string;
    AddressLine1?: string;
    Town?: string;
    Latitude: number;
    Longitude: number;
    AccessComments?: string;
  };
  NumberOfPoints?: number;
  UsageCost?: string;
  Connections?: Array<{
    ConnectionTypeID?: number;
    StatusTypeID?: number;
    LevelID?: number;
    PowerKW?: number;
    Quantity?: number;
    CurrentTypeID?: number;
    Amps?: number;
    Voltage?: number;
  }>;
};

const CURRENT_TYPE_NAMES: Record<number, string> = {
  10: "AC (Enfas)",
  20: "AC (Trefas)",
  30: "DC",
};

const STATUS_NAMES: Record<number, string> = {
  50: "Operativ",
  75: "Delvis operativ",
  100: "Stängd",
};

function parseOcmParking(payload: unknown): ParkingPlace[] {
  if (!Array.isArray(payload)) return [];
  const parsedAt = new Date().toISOString();
  return (payload as OcmPoi[]).flatMap((p): ParkingPlace[] => {
    const addr = p.AddressInfo;
    if (!addr || !Number.isFinite(addr.Latitude) || !Number.isFinite(addr.Longitude)) return [];
    if (isTestOrJunkPlace(addr.Title ?? "")) return [];
    if (isNonStockholmTown(addr.Town) || mentionsFarOutsideStockholm(`${addr.Title ?? ""} ${addr.AddressLine1 ?? ""}`)) return [];
    const rawList = (p.Connections ?? []).filter((c) => (c.Quantity ?? 1) >= 1);
    // OCM saknar ibland riktiga uttagsantal: vissa garage har en rad per parkeringsplats
    // (t.ex. 325 identiska rader utan Quantity). Då är antalet osäkert och visas inte.
    const bulkIdentical = rawList.length >= 20
      && rawList.every((c) => typeof c.Quantity !== "number" || c.Quantity <= 0)
      && new Set(rawList.map((c) => `${c.ConnectionTypeID ?? 0}|${c.PowerKW ?? 0}|${c.CurrentTypeID ?? 0}|${c.StatusTypeID ?? 0}`)).size === 1;
    const rawConnections: EvConnection[] = rawList.flatMap((c): EvConnection[] => {
      const qty = c.Quantity ?? 1;
      const kw = c.PowerKW ?? 0;
      const type = mapOcmConnectionType(c.ConnectionTypeID);
      const rawCurrent = CURRENT_TYPE_NAMES[c.CurrentTypeID ?? 0] ?? "";
      return [{
        quantity: bulkIdentical ? 1 : qty,
        quantityUnknown: bulkIdentical || undefined,
        powerKW: kw,
        type,
        status: STATUS_NAMES[c.StatusTypeID ?? 0] ?? "Status okänd",
        currentType: normalizeEvCurrentType(rawCurrent, type, kw, c.Voltage ?? 0),
        amps: c.Amps ?? 0,
        voltage: c.Voltage ?? 0,
      }];
    });
    const connections = bulkIdentical
      ? rawConnections.slice(0, 1)
      : aggregateEvConnections(rawConnections);
    // NumberOfPoints kan vara parkeringsplatser. Räkna bara verkliga uttagsrader.
    const countedPoints = totalConnectorCount(connections);
    const totalPoints = connections.length > 0 && countedPoints > 0 ? countedPoints : undefined;
    const area = normalizeTownCase(fixKnownTypos(addr.Town || "Stockholm"));
    const cleanAddr = sanitizeAddress(addr.AddressLine1, area);
    const isGarageLike = /\b(p-?hus|garage|parkeringshus)\b/i.test(`${addr.Title ?? ""} ${addr.AccessComments ?? ""}`);
    const cleanName = sanitizePlaceName(addr.Title, undefined, cleanAddr, area, isGarageLike ? "garage" : "surface", totalPoints ?? 0);
    const price = translateEvUsageCost(p.UsageCost, false);
    const restricted = isRestrictedAccessText(`${addr.Title ?? ""} ${addr.AccessComments ?? ""}`);
    const op = evOperatorForName(`${addr.Title ?? ""} ${addr.AccessComments ?? ""}`);
    return [{
      id: "ocm-" + p.ID,
      name: cleanName,
      address: cleanAddr,
      area,
      lat: addr.Latitude,
      lng: addr.Longitude,
      kind: isGarageLike ? "garage" : "surface",
      tariff: null,
      free: false,
      verifiedFree: false,
      evFree: price.evFree,
      evCharging: true,
      evUsageCost: p.UsageCost?.trim() || undefined,
      priceText: price.priceText,
      note: addr.AccessComments ? "Info: " + addr.AccessComments : "Laddstation från Open Charge Map. Kontrollera alltid pris och tillgänglighet på plats.",
      evSpaces: totalPoints,
      evMaxKw: maxPowerKw(connections),
      evStatusText: connections.find((c) => c.status !== "Status okänd")?.status ?? "Status okänd",
      evConnections: connections.length > 0 ? connections : undefined,
      operator: op?.label,
      accessRestricted: restricted || undefined,
      accessReason: restricted ? "Begränsad åtkomst (privat/gäster)" : undefined,
      sourceLabel: "Open Charge Map",
      source: "ocm",
      updatedAt: parsedAt,
    }];
  });
}

type OfficialFeature = {
  id?: string | number;
  type?: string;
  geometry?: { type?: string; coordinates?: unknown };
  properties?: Record<string, unknown>;
  [key: string]: unknown;
};

type OfficialRule = "pmotorcykel" | "prorelsehindrad" | "ptillaten";

function officialCoordinate(value: unknown): LatLng | null {
  if (!Array.isArray(value) || value.length < 2) return null;
  const lng = Number(value[0]);
  const lat = Number(value[1]);
  return Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? [lat, lng] : null;
}

function officialLinePositions(value: unknown): LatLng[] {
  if (!Array.isArray(value)) return [];
  const directLine = value.map(officialCoordinate);
  if (directLine.length >= 2 && directLine.every((position): position is LatLng => position !== null)) return directLine;

  return value
    .map(officialLinePositions)
    .sort((first, second) => second.length - first.length)[0] ?? [];
}

function lineMidpoint(positions: LatLng[]): LatLng | null {
  if (positions.length === 0) return null;
  if (positions.length === 1) return positions[0];

  const segmentLengths = positions.slice(1).map((position, index) => distanceKm(positions[index], position));
  const totalLength = segmentLengths.reduce((sum, length) => sum + length, 0);
  if (totalLength === 0) return positions[0];

  let traversed = 0;
  for (let index = 0; index < segmentLengths.length; index += 1) {
    const segmentLength = segmentLengths[index];
    if (traversed + segmentLength >= totalLength / 2) {
      const progress = (totalLength / 2 - traversed) / segmentLength;
      const start = positions[index];
      const end = positions[index + 1];
      return [start[0] + (end[0] - start[0]) * progress, start[1] + (end[1] - start[1]) * progress];
    }
    traversed += segmentLength;
  }
  return positions[positions.length - 1];
}

function isWithinArea(place: ParkingPlace, scope: AreaScope) {
  const positions = place.positions?.length ? place.positions : [[place.lat, place.lng] as LatLng];
  return positions.some((position) => distanceKm(scope.center, position) <= scope.radiusKm) || distanceKm(scope.center, [place.lat, place.lng]) <= scope.radiusKm;
}

// Shoelace i lokala meter – används endast för att välja det mest specifika taxeområdet vid överlapp.
function polygonAreaM2(polygon: LatLng[]) {
  const metersPerDegree = 111_320;
  const lngScale = Math.cos((STOCKHOLM_CENTER[0] * Math.PI) / 180) * metersPerDegree;
  let total = 0;
  for (let index = 0, previous = polygon.length - 1; index < polygon.length; previous = index++) {
    const xPrevious = polygon[previous][1] * lngScale;
    const yPrevious = polygon[previous][0] * metersPerDegree;
    const xCurrent = polygon[index][1] * lngScale;
    const yCurrent = polygon[index][0] * metersPerDegree;
    total += xPrevious * yCurrent - xCurrent * yPrevious;
  }
  return Math.abs(total / 2);
}

// Taxan för en valfri punkt avgörs av stadens officiella taxeområden (med hål och delpolygoner).
// Vid överlappande områden väljs den minsta (mest specifika) polygonen.
function tariffAtPosition(point: LatLng): { tariff: TariffId; street?: string } | null {
  const areaMatch = TAX_AREAS
    .filter((area) => taxAreaContains(area, point))
    .map((area) => ({
      tariff: area.tariff,
      area: area.polygons.reduce((sum, polygon) => sum
        + polygonAreaM2(polygon.outer)
        - polygon.holes.reduce((holeSum, hole) => holeSum + polygonAreaM2(hole), 0), 0),
    }))
    .sort((first, second) => first.area - second.area)[0];
  return areaMatch ? { tariff: areaMatch.tariff } : null;
}

function officialProperty(properties: Record<string, unknown>, ...names: string[]): string | undefined {
  const matchingName = Object.keys(properties).find((key) =>
    names.some((name) => key.toLowerCase() === name.toLowerCase()),
  );
  const value = matchingName ? properties[matchingName] : undefined;
  return typeof value === "string" || typeof value === "number" ? String(value).trim() || undefined : undefined;
}

function formatOfficialTime(value: string | undefined): string | undefined {
  if (!value || !/^\d{1,4}$/.test(value)) return undefined;
  const paddedValue = value.padStart(4, "0");
  const hours = Number(paddedValue.slice(0, 2));
  const minutes = Number(paddedValue.slice(2));
  if (hours > 23 || minutes > 59) return undefined;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}

// Maxtid från Trafikkontorets föreskrifter (max_minutes prioriteras, annars max_hours).
function officialMaxMinutes(properties: Record<string, unknown>): number | undefined {
  const minutes = Number(String(officialProperty(properties, "max_minutes") ?? "").replace(",", "."));
  if (Number.isFinite(minutes) && minutes > 0 && minutes <= 24 * 60) return Math.round(minutes);
  const hours = Number(String(officialProperty(properties, "max_hours") ?? "").replace(",", "."));
  if (Number.isFinite(hours) && hours > 0 && hours <= 24) return Math.round(hours * 60);
  return undefined;
}

// OSM maxstay skrivs som "2 hours", "90 minutes" eller "30 min".
// Bart "m" tolkas inte (kan betyda månad) – minuter kräver minst "min".
function parseOsmMaxstay(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const match = value.match(/([\d.,]+)\s*(minuter|minut|mins|minute|minutes|min|timmar|timme|hours|hour|hrs|hr|tim|h)/i);
  if (!match) return undefined;
  const amount = Number(match[1].replace(",", "."));
  if (!Number.isFinite(amount) || amount <= 0) return undefined;
  const unit = match[2].toLowerCase();
  const isMinute = /^(min|mins|minute|minutes|minut|minuter)$/.test(unit);
  const minutes = isMinute ? amount : amount * 60;
  return minutes > 0 && minutes <= 24 * 60 ? Math.round(minutes) : undefined;
}

function officialRuleDetails(properties: Record<string, unknown>): string[] {
  const maxMinutes = officialProperty(properties, "max_minutes");
  const maxHours = officialProperty(properties, "max_hours");
  const startTime = formatOfficialTime(officialProperty(properties, "start_time"));
  const endTime = formatOfficialTime(officialProperty(properties, "end_time"));
  const dayType = officialProperty(properties, "day_type");
  const startWeekday = officialProperty(properties, "start_weekday");
  const details: string[] = [];

  if (maxMinutes) details.push(`Max ${maxMinutes} min`);
  else if (maxHours) details.push(`Max ${maxHours} tim`);

  const days = [dayType, startWeekday].filter(Boolean).join(", ");
  if (startTime && endTime) details.push(`${days ? `${days} ` : ""}${startTime}–${endTime}`);
  else if (days) details.push(days);

  return details;
}

function parseOfficialRuleParking(payload: unknown, rule: OfficialRule): ParkingPlace[] {
  const parsedAt = new Date().toISOString();
  const container = payload && typeof payload === "object" ? payload as Record<string, unknown> : {};
  const features = Array.isArray(payload)
    ? payload
    : Array.isArray(container.features)
      ? container.features
      : Object.values(container).find(Array.isArray) ?? [];
  if (!Array.isArray(features)) return [];

  return (features as OfficialFeature[]).flatMap((feature, index): ParkingPlace[] => {
    const properties = feature.properties ?? feature as Record<string, unknown>;
    const geometry = feature.geometry ?? properties.geometry as OfficialFeature["geometry"];
    const positions = officialLinePositions(geometry?.coordinates ?? properties.coordinates ?? properties.koordinater);
    const point = lineMidpoint(positions);
    if (!point) return [];
    const [lat, lng] = point;
    const streetName = officialProperty(properties, "street_name", "gata", "street", "gatunamn");
    const addressValue = officialProperty(properties, "address", "adress");
    const rawRuleAddress = addressValue && !/^<.*saknas>$/i.test(addressValue) ? addressValue : streetName;
    // En föreskrift utan gatuadress (t.ex. ADDRESS "<Adress saknas>") säger bara vilken
    // stadsdel platsen ligger i. Den kan inte visas som en meningsfull parkeringsplats,
    // så den hoppas över i stället för att bli "Vasastaden (adress saknas i kartdata)".
    if (!rawRuleAddress || !rawRuleAddress.trim() || /^[-?\d.]+,\s*[-?\d.]+$/.test(rawRuleAddress.trim())) return [];
    const address = rawRuleAddress;
    const citation = officialProperty(properties, "citation", "föreskrift", "foreskrift");
    const serviceText = officialProperty(properties, "other_info", "beskrivning", "description");
    const tariff = officialProperty(properties, "parking_rate", "avgift", "taxa");
    const placeType = officialProperty(properties, "vf_plats_typ");
    const vehicle = officialProperty(properties, "vehicle", "fordon");
    const district = officialProperty(properties, "city_district", "stadsdel");
    const normalizedPlaceType = normalize(placeType ?? "");
    const normalizedVehicle = normalize(vehicle ?? "");
    const isMotorcycle = rule === "pmotorcykel" || normalizedPlaceType.includes("motorcykel") || normalizedVehicle.includes("motorcykel");
    const isDisabled = rule === "prorelsehindrad" || normalizedPlaceType.includes("rorelsehindrad") || normalizedVehicle.includes("rorelsehindrad");
    // Buss-, lastbils-, cykel- och utryckningsplatser är inte allmän bilparkering.
    const otherVehicle = normalizedVehicle !== "" && !["fordon", "personbil", "bil", "motorcykel", "rorelsehindrade"].includes(normalizedVehicle);
    // Platser som är reserverade för särskilda fordon eller parkeringsförbud ska aldrig
    // visas som tillåten allmän bilparkering.
    const isReservedForOthers = !isMotorcycle && !isDisabled
      && (otherVehicle || normalizedPlaceType.includes("reserverad") || normalizedPlaceType.includes("beskickning") || isForbiddenOfficialRule(placeType ?? ""));
    if (isReservedForOthers) return [];
    const isUncertainCode = !isMotorcycle && !isDisabled && isUncertainOfficialTypeCode(placeType ?? "");
    const isFree = /^avgiftsfri\b/i.test(tariff ?? "") && !isUncertainCode;
    const tariffMatch = normalize(tariff ?? "").match(/\btaxa\s*([1-5])\b/);
    const tariffId = tariffMatch ? Number(tariffMatch[1]) as TariffId : null;
    const mcTariff = isMotorcycle ? parseMcTariffId(tariff ?? "") : null;
    const hasResidentRate = /boende:\s*\d+/i.test(tariff ?? "");
    const restrictionDetails = officialRuleDetails(properties);
    const maxMinutes = officialMaxMinutes(properties);
    const otherInfo = restrictionDetails.join(" · ") || undefined;
    const identifier = String(feature.id ?? officialProperty(properties, "id", "objectid", "feature_object_id", "fid") ?? `${lat}-${lng}-${index}`);
    const displayType = normalizeRuleTypeLabel(placeType ?? "");
    const readableName = displayType && displayType.length >= 4 && !/^[\d\s-]+$/.test(displayType) ? displayType : streetName;
    const safeArea = district ? `Stockholms stad · ${district}` : "Stockholms stad";
    const safeAddress = sanitizeAddress(address, district || "Stockholm");
    return [{
      id: `stockholm-open-data-${rule}-${identifier}`,
      name: isMotorcycle ? "MC-parkering" : isDisabled ? "Parkering för rörelsehindrade" : readableName || safeAddress,
      typeLabel: readableName && readableName !== streetName ? readableName : undefined,
      address: safeAddress,
      area: safeArea,
      lat,
      lng,
      positions,
      kind: "street",
      tariff: isMotorcycle ? null : tariffId,
      mcTariff,
      free: isFree,
      verifiedFree: isFree,
      isResidentPermit: hasResidentRate && !isDisabled && !isMotorcycle,
      priceText: tariff == null ? "Taxa ej rapporterad i föreskriften" : `Taxa enligt Stockholms stad: ${String(tariff)}`,
      note: [citation && `Föreskrift: ${citation}`, otherInfo].filter(Boolean).join(" · ") || (isMotorcycle
        ? "Endast motorcyklar enligt Stockholms stads gällande föreskrift. Kontrollera skyltning på plats."
        : isDisabled
          ? "För rörelsehindrade med PRH-tillstånd enligt Stockholms stads gällande föreskrift. Kontrollera skyltning på plats."
          : "Tillåten gatuparkering enligt Stockholms stads gällande föreskrift. Kontrollera alltid skyltning på plats."),
      serviceText,
      maxMinutes,
      disabledSpaces: isDisabled ? 1 : undefined,
      mcSpaces: isMotorcycle ? 1 : undefined,
      sourceLabel: "Stockholms stad",
      source: "stockholm-open-data",
      updatedAt: parsedAt,
    }];
  });
}

async function fetchOverpass(query: string) {
  let lastError: Error | undefined;
  const body = `data=${encodeURIComponent(query)}`;
  const deadline = Date.now() + OVERPASS_TOTAL_BUDGET_MS;
  for (const endpoint of OVERPASS_ENDPOINTS) {
    const remaining = deadline - Date.now();
    if (remaining < 500) break;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), Math.min(OVERPASS_TIMEOUT_MS, remaining));
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
        body,
        signal: controller.signal,
      });
      if (!response.ok) throw new Error(`Overpass svarade ${response.status}`);
      const text = await response.text();
      if (!text.trim().startsWith("{")) throw new Error(`Overpass svarade ej JSON (${endpoint})`);
      return JSON.parse(text);
    } catch (error) {
      lastError = error instanceof Error ? error : new Error("Overpass kunde inte nås");
    } finally {
      window.clearTimeout(timeout);
    }
  }
  throw lastError ?? new Error("Overpass kunde inte nås");
}

function bundledDataUrls(fileName: string) {
  return Array.from(new Set([
    `${import.meta.env.BASE_URL}data/${fileName}`,
    `/data/${fileName}`,
  ]));
}

async function fetchWithTimeout(url: string, init?: RequestInit, timeoutMs = 10_000): Promise<Response> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    window.clearTimeout(timer);
  }
}

// Vid start laddas alltid den paketerade ögonblicksbilden, så att totalen och urvalet blir
// exakt samma i varje webbläsare och inte beror på vilka externa API:er som svarar just då.
// Manuell Live-uppdatering och den automatiska uppdateringen hämtar fortsatt färska data.
let preferBundledSnapshot = false;

async function fetchJsonWithBundledFallback(apiUrl: string, fileName: string, init?: RequestInit) {
  // Den inbyggda appen (Capacitor) har ingen lokal /api-proxy, så hoppa direkt till paketerad data.
  if (!isNativeApp() && !preferBundledSnapshot) {
    try {
      const response = await fetchWithTimeout(apiUrl, init, 5000);
      if (response.ok && (response.headers.get("content-type") ?? "").includes("json")) return response.json();
    } catch {
      // GitHub Pages has no API proxy, so use the bundled public-data snapshot.
    }
  }

  for (const bundledUrl of bundledDataUrls(fileName)) {
    try {
      const bundledResponse = await fetchWithTimeout(bundledUrl, undefined, 10_000);
      if (bundledResponse.ok) {
        return await bundledResponse.json();
      }
    } catch {
      // Nätfel eller ogiltig JSON på den här adressen – prova nästa.
    }
  }

  throw new Error(`Kunde inte hämta ${fileName}`);
}

type NobilStation = {
  csmd?: NobilStation;
  id?: string | number;
  active?: boolean | number | string;
  name?: string;
  address?: string;
  city?: string;
  geolocation?: string;
  chargerpointnumber?: number | string;
  usercomment?: string;
  accessibility?: string;
  parkingfee?: boolean | number | string;
  Street?: string;
  House_number?: string;
  City?: string;
  Position?: string;
  Number_charging_points?: number | string;
  Description_of_location?: string;
  User_comment?: string;
  Station_status?: number | string;
  International_id?: string;
};

function parseNobilParking(payload: unknown): ParkingPlace[] {
  const parsedAt = new Date().toISOString();
  const items = Array.isArray(payload)
    ? payload
    : payload && typeof payload === "object"
      ? Object.values(payload as Record<string, unknown>).find(Array.isArray) ?? []
      : [];
  if (!Array.isArray(items)) return [];

  return (items as NobilStation[]).flatMap((station): ParkingPlace[] => {
    const details = station.csmd ?? station;
    if (details.active === false || details.active === 0 || details.active === "false" || details.Station_status === 0 || details.Station_status === "0") return [];
    const coordinates = (details.geolocation ?? details.Position)?.match(/\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*\)/);
    if (!coordinates) return [];
    const lat = Number(coordinates[1]);
    const lng = Number(coordinates[2]);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return [];
    // NOBIL lägger ofta till ett internt anläggningsnummer efter namnet (t.ex.
    // "Vallgossen garage 105192" och "Viking P-Hus 101710"). Det tas bort.
    const rawNobilName = stripFacilityCode(details.name ?? "");
    if (isTestOrJunkPlace(rawNobilName)) return [];
    if (isNonStockholmTown(details.city || details.City) || mentionsFarOutsideStockholm(`${rawNobilName} ${details.Street ?? ""}`)) return [];

    const area = fixKnownTypos(details.city || details.City || "Stockholm");
    const rawAddr = details.address || [details.Street, details.House_number].filter(Boolean).join(" ");
    const address = sanitizeAddress(rawAddr, area);
    const isGarageLike = /\b(p-?hus|garage|parkeringshus)\b/i.test(`${rawNobilName} ${details.Description_of_location ?? ""}`);
    // NOBIL:s Number_charging_points är en aggregerad siffra som ofta speglar garagekapacitet
    // och saknar kontaktuppgifter. Den visas aldrig som antal uttag.
    const name = sanitizePlaceName(rawNobilName, undefined, address, area, isGarageLike ? "garage" : "surface", 0);
    const noteText = [details.accessibility, details.usercomment, details.Description_of_location, details.User_comment].filter(Boolean).join(". ");
    const restricted = isRestrictedAccessText(`${rawNobilName} ${noteText}`);
    const op = evOperatorForName(`${rawNobilName} ${noteText}`);

    return [{
      id: `nobil-${String(details.International_id ?? details.id ?? `${lat}-${lng}`)}`,
      name,
      address,
      area,
      lat,
      lng,
      kind: isGarageLike ? "garage" : "surface",
      tariff: null,
      free: false,
      priceText: "Laddpris okänt",
      note: noteText || "Laddstation från NOBIL. Uttagstyp och laddpris saknas i öppen databas och måste kontrolleras på plats.",
      evCharging: true,
      evStatusText: "Status okänd",
      operator: op?.label,
      accessRestricted: restricted || undefined,
      accessReason: restricted ? "Privat/begränsad laddstation (BRF/gäster)" : undefined,
      sourceLabel: "NOBIL",
      source: "nobil",
      updatedAt: parsedAt,
    }];
  });
}

function categoryLabel(category: Category) {
  if (typeof category === "number") return `Taxa ${category}`;
  if (category === "garage") return "Garage";
  if (category === "street") return "Gatuparkering";
  if (category === "free") return "Gratis";
  if (category === "disabled") return "Rörelsehindrad";
  if (category === "ev") return "Elbil";
  if (category === "mc") return "MC";
  if (category === "resident") return "Boende";
  return "Alla parkeringar";
}

function categoryLabelEn(category: Category) {
  if (typeof category === "number") return `Tariff ${category}`;
  if (category === "garage") return "Garages";
  if (category === "street") return "Street parking";
  if (category === "free") return "Free parking";
  if (category === "disabled") return "Accessible parking";
  if (category === "ev") return "EV charging";
  if (category === "mc") return "Motorcycle parking";
  if (category === "resident") return "Resident parking";
  return "All parking";
}

// Kort beskrivning av aktiva filter för tomma lägen, så användaren ser varför
// en gata eller ett område som finns ändå ger noll träffar.
function activeFilterSummary(criteria: FilterCriteria, english: boolean): string {
  const parts: string[] = [];
  const { category } = criteria;
  if (category === "free") parts.push(english ? "Free" : "Gratis");
  else if (category === "garage") parts.push("Garage");
  else if (category === "street") parts.push(english ? "Street" : "Gata");
  else if (category === "disabled") parts.push(english ? "Accessible" : "Rörelsehindrad");
  else if (category === "ev") parts.push(english ? "EV" : "Elbil");
  else if (category === "mc") parts.push("MC");
  else if (category === "resident") parts.push(english ? "Residents" : "Boende");
  else if (typeof category === "number") parts.push(english ? `Tariff ${category}` : `Taxa ${category}`);
  if (criteria.freeOnly && category !== "free") parts.push(english ? "Free" : "Gratis");
  if (criteria.cleaningSoonOnly) parts.push(english ? "Street cleaning soon" : "Städtid snart");
  if (criteria.evMinPower > 0) parts.push(english ? `at least ${criteria.evMinPower} kW` : `minst ${criteria.evMinPower} kW`);
  if (criteria.evConnector !== "all") parts.push(criteria.evConnector === "type2" ? "Type 2" : criteria.evConnector.toUpperCase());
  if (criteria.evOperator !== "all") parts.push(criteria.evOperator);
  if (criteria.evFreeOnly) parts.push(english ? "Free charging" : "Gratis laddning");
  if (criteria.residentDistrict !== "all") parts.push(english ? "Resident district" : "Boendedistrikt");
  if (criteria.includeRestricted) parts.push(english ? "Including restricted" : "Inklusive begränsade");
  const areaLabel = (criteria.areaScope as { label?: string } | null)?.label;
  if (criteria.limitToArea && areaLabel) parts.push(english ? `Area: ${areaLabel}` : `Område: ${areaLabel}`);
  return parts.length ? parts.join(" + ") : (english ? "active filters" : "aktiva filter");
}

// Söktexten byggs en gång per plats. Förut normaliserades alla strängar om för varje
// plats och varje tangenttryckning, vilket gjorde sökningen tung.
const SEARCHABLE_TEXT_CACHE = new WeakMap<ParkingPlace, string>();
let lastSearchNeedleRaw = "\u0000";
let lastSearchNeedle = "";

function normalizedSearchNeedle(rawNeedle: string): string {
  if (rawNeedle === lastSearchNeedleRaw) return lastSearchNeedle;
  lastSearchNeedleRaw = rawNeedle;
  lastSearchNeedle = normalize(rawNeedle).replace(/\s+/g, " ").trim();
  return lastSearchNeedle;
}

function searchablePlaceText(place: ParkingPlace): string {
  const cached = SEARCHABLE_TEXT_CACHE.get(place);
  if (cached !== undefined) return cached;
  // Den interna platshållaren för saknad adress ska inte gå att söka fram som skräp.
  const searchableAddress = (place.address ?? "").replace(/\s*\((?:adress saknas i kartdata|address missing in map data)\)/gi, "");
  const tokens: string[] = [place.name, searchableAddress, place.area, place.kind === "garage" ? "garage p-hus p hus parkeringshus" : "", place.operator ?? ""];
  if (place.tariff) tokens.push(`taxa ${place.tariff} tariff ${place.tariff} zon ${place.tariff}`);
  if (place.mcTariff) tokens.push(`taxa ${place.mcTariff} mc motorcykel motorcycle`);
  if (place.free) tokens.push("gratis free avgiftsfri");
  if ((place.disabledSpaces ?? 0) > 0) tokens.push("rörelsehindrad handikapp disabled prh");
  if ((place.mcSpaces ?? 0) > 0) tokens.push("mc motorcykel motorcycle");
  if (place.kind === "street") tokens.push("gata street gatuparkering");
  if (hasEvCharging(place)) tokens.push("elbil laddning laddare laddplats ev charging");
  if (place.isResidentPermit) tokens.push("boende boendeparkering resident");
  const text = normalize(tokens.join(" "));
  SEARCHABLE_TEXT_CACHE.set(place, text);
  return text;
}

function matchesSearchQuery(place: ParkingPlace, rawNeedle: string): boolean {
  const needle = normalizedSearchNeedle(rawNeedle);
  if (!needle) return true;
  // Generiska skräppnamn ("Parkering 2", "Garage 3") ska inte matcha hundratals
  // riktiga parkeringar via ordet "parkering" och en siffra i taxan.
  if (/^(?:parkering|parking|garage)\s+\d+$/.test(needle)) return false;
  const hay = searchablePlaceText(place);
  if (hay.includes(needle)) return true;
  // Stöd svensk bestämd form (t.ex. "konserthuset" -> "konserthus" matchar "Konserthusgaraget").
  const words = needle.split(" ").filter(Boolean);
  return words.every((word) => {
    if (hay.includes(word)) return true;
    if (word.length >= 6 && /(et|en)$/.test(word)) {
      const stem = word.slice(0, -2);
      if (stem.length >= 4 && hay.includes(stem)) return true;
    }
    return false;
  });
}

function replaceSource(places: ParkingPlace[], source: ParkingPlace["source"], incoming: ParkingPlace[]) {
  return [...places.filter((place) => place.source !== source), ...incoming];
}

function mergePlacesById(places: ParkingPlace[], incoming: ParkingPlace[]) {
  const merged = new Map(places.map((place) => [place.id, place]));
  incoming.forEach((place) => merged.set(place.id, place));
  return [...merged.values()];
}

function replaceOfficialRules(places: ParkingPlace[], rules: OfficialRule[], incoming: ParkingPlace[]) {
  const prefixes = rules.map((rule) => `stockholm-open-data-${rule}-`);
  return [...places.filter((place) => !prefixes.some((prefix) => place.id.startsWith(prefix))), ...incoming];
}

const STREET_RULE_CELL_DEGREES = 0.002; // ca 220 m – större än sökradien nedan
const STREET_RULE_MATCH_KM = 0.08;

// Kopplar OSM-poster utan adress till närmaste gatu-föreskrift. Föreskrifterna läggs i ett
// rutnät så att varje post bara jämförs med gatorna i sin närhet – annars blir det
// hundra miljoner avståndsberäkningar när hela datasetet är laddat.
function addNearbyStreetAddresses(places: ParkingPlace[]): ParkingPlace[] {
  const streetRules = places.filter((place) => place.source === "stockholm-open-data" && place.kind === "street" && !/^[-\d.]+,\s*[-\d.]+$/.test(place.address) && !/adress saknas|address missing/i.test(place.address));
  if (streetRules.length === 0) return places;

  const ruleCells = new Map<string, ParkingPlace[]>();
  streetRules.forEach((rule) => {
    const key = `${Math.floor(rule.lat / STREET_RULE_CELL_DEGREES)}:${Math.floor(rule.lng / STREET_RULE_CELL_DEGREES)}`;
    const bucket = ruleCells.get(key);
    if (bucket) bucket.push(rule);
    else ruleCells.set(key, [rule]);
  });

  let changed = false;
  const missingAddress = (address: string) => /^[-\d.]+,\s*[-\d.]+$/.test(address) || /adress saknas|address missing/i.test(address);
  const enriched = places.map((place) => {
    if (place.source !== "osm" || !missingAddress(place.address)) return place;
    const centreLat = Math.floor(place.lat / STREET_RULE_CELL_DEGREES);
    const centreLng = Math.floor(place.lng / STREET_RULE_CELL_DEGREES);
    let nearestStreet: ParkingPlace | undefined;
    let nearestKm = Number.POSITIVE_INFINITY;

    for (let latOffset = -1; latOffset <= 1; latOffset += 1) {
      for (let lngOffset = -1; lngOffset <= 1; lngOffset += 1) {
        const bucket = ruleCells.get(`${centreLat + latOffset}:${centreLng + lngOffset}`);
        if (!bucket) continue;
        bucket.forEach((rule) => {
          const km = distanceKm([place.lat, place.lng], [rule.lat, rule.lng]);
          if (km < nearestKm) {
            nearestKm = km;
            nearestStreet = rule;
          }
        });
      }
    }

    if (!nearestStreet || nearestKm > STREET_RULE_MATCH_KM) return place;
    changed = true;
    return {
      ...place,
      address: `Nära ${nearestStreet.address}`,
      area: nearestStreet.area,
    };
  });

  return changed ? enriched : places;
}

// Små SVG-flaggor (emoji-flaggor syns som bokstäver i Windows).
function FlagSE() {
  return (
    <svg viewBox="0 0 16 10" width="18" height="12" aria-hidden="true">
      <rect width="16" height="10" fill="#006AA7" />
      <rect x="5" width="2" height="10" fill="#FECC02" />
      <rect y="4" width="16" height="2" fill="#FECC02" />
    </svg>
  );
}

function FlagGB() {
  return (
    <svg viewBox="0 0 60 40" width="18" height="12" aria-hidden="true">
      <rect width="60" height="40" fill="#012169" />
      <path d="M0 0l60 40M60 0L0 40" stroke="#fff" strokeWidth="8" />
      <path d="M0 0l60 40M60 0L0 40" stroke="#C8102E" strokeWidth="3" />
      <path d="M30 0v40M0 20h60" stroke="#fff" strokeWidth="13" />
      <path d="M30 0v40M0 20h60" stroke="#C8102E" strokeWidth="8" />
    </svg>
  );
}

function App() {
  const mapNodeRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const mapReadyRef = useRef(false);
  // HTML-markörer per lager – synkas mot önskat tillstånd utan att flimra.
  const parkingMarkersRef = useRef(new Map<string, MapLibreMarker>());
  const placeByIdRef = useRef(new Map<string, ParkingPlace>());
  const streetPlaceByIdRef = useRef(new Map<string, ParkingPlace>());
  const clickMarkerRef = useRef<MapLibreMarker | null>(null);
  const searchMarkerRef = useRef<MapLibreMarker | null>(null);
  const parkedCarMarkerRef = useRef<MapLibreMarker | null>(null);
  const userMarkerRef = useRef<MapLibreMarker | null>(null);
  const lastGeocodeRef = useRef(0);
  // Gör att ett sent svar på en gammal sökterm inte skriver över en nyare sökning.
  const geocodeRequestRef = useRef(0);
  const lastMcFitCountRef = useRef(0);
  const routeInfoRef = useRef<RouteInfo | null>(null);
  const lastRerouteRef = useRef(0);
  const lastPosRef = useRef<LatLng | null>(null);
  const headingRef = useRef(0);
  const drivingZoomRef = useRef<number>(readDrivingZoom());
  const deferredPromptRef = useRef<BeforeInstallPromptEvent | null>(null);
  const installActionRef = useRef<HTMLButtonElement>(null);
  const searchFormRef = useRef<HTMLFormElement>(null);
  const skipNextSearchFocusRef = useRef(false);
  const loadedGlobalRulesRef = useRef(new Set<OfficialRule>());
  const globalRuleCountsRef = useRef(new Map<OfficialRule, number>());
  const loadedGlobalOsmRef = useRef(new Set<"garage" | "free">());

  const [allParking, setAllParking] = useState<ParkingPlace[]>(() => [...LOCAL_PARKING, ...STOCKHOLM_HUBS]);
  const [category, setCategory] = useState<Category>("all");
  const [query, setQuery] = useState("");
  const [serviceTonightOnly, setServiceTonightOnly] = useState(false);
  const [residentDistrict, setResidentDistrict] = useState("all");
  const [evMinPower, setEvMinPower] = useState(0);
  const [evConnector, setEvConnector] = useState<EvConnectorFilter>("all");
  const [evOperator, setEvOperator] = useState("all");
  const [evFreeOnly, setEvFreeOnly] = useState(false);
  // Gratis + Elbil samtidigt (kategori Elbil + gratis just nu / gratis laddning).
  const [freeOnly, setFreeOnly] = useState(false);
  const [includeRestricted, setIncludeRestricted] = useState(false);
  const [calcTariff, setCalcTariff] = useState<TariffId>(3);
  const [calcStartInput, setCalcStartInput] = useState(() => toLocalDateTimeInput(new Date()));
  const [calcEndInput, setCalcEndInput] = useState(() => toLocalDateTimeInput(new Date(Date.now() + 3 * 60 * 60 * 1000)));
  const [searchLocations, setSearchLocations] = useState<SearchLocation[]>([]);
  const [searching, setSearching] = useState(false);
  const [areaLoading, setAreaLoading] = useState(false);
  // All data laddas vid start. Lista, räknare och karta visas först när allt är på plats,
  // så att totalen aldrig ändras mitt i användningen.
  const [bootLoading, setBootLoading] = useState(true);
  const fetchSeqRef = useRef(0);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<number>(() => Date.now());
  // "live" = senaste uppdateringen lyckades, "saved" = nätverket svarade inte och sparad data visas.
  const [dataMode, setDataMode] = useState<"live" | "saved">("live");
  const [selectedParking, setSelectedParking] = useState<ParkingPlace | null>(null);
  const [selectedZone, setSelectedZone] = useState<TariffId | null>(null);
  const [userPosition, setUserPosition] = useState<LatLng | null>(null);
  const [searchPosition, setSearchPosition] = useState<LatLng | null>(null);
  const [searchLabel, setSearchLabel] = useState<string | undefined>(undefined);
  const [areaScope, setAreaScope] = useState<AreaScope | null>(null);
  const [limitToArea, setLimitToArea] = useState(false);
  const [viewCenter, setViewCenter] = useState<LatLng>(STOCKHOLM_CENTER);
  const [mapSettled, setMapSettled] = useState(false);
  const [mapReferenceCenter, setMapReferenceCenter] = useState<LatLng>(STOCKHOLM_CENTER);
  const [mapViewDirty, setMapViewDirty] = useState(false);
  const userDraggedMapRef = useRef(false);
  const [mapZoom, setMapZoom] = useState(13);
  const [mapReady, setMapReady] = useState(false);
  const [legendOpen, setLegendOpen] = useState(false);
  // 3D-perspektiv som Google Maps/Waze i körläge. Kan stängas av till platt 2D i Profil.
  const [map3dEnabled, setMap3dEnabled] = useState(() => readMap3dEnabled());
  const map3dRef = useRef(map3dEnabled);
  const [locating, setLocating] = useState(false);
  const [online, setOnline] = useState(navigator.onLine);
  // Panelen är öppen även på mobil så att nya användare ser platser och priser direkt.
  const [panelOpen, setPanelOpen] = useState(true);
  // Mobil: sökpanelen glider upp när man panorrerar kartan så att kartan får hela skärmen.
  // Pilen som ligger kvar högst upp öppnar panelen igen.
  const [panelCollapsed, setPanelCollapsed] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);
  const [routeInfo, setRouteInfo] = useState<RouteInfo | null>(null);
  const [routeLoading, setRouteLoading] = useState(false);
  const [navTarget, setNavTarget] = useState<ParkingPlace | null>(null);
  // Apple Maps erbjuds bara på iPhone/iPad i webbläsaren, inte i den inbyggda appen.
  const showApple = isIosDevice() && !isNativeApp();
  const [offlineReady, setOfflineReady] = useState(localStorage.getItem("parksthlm-offline-ready") === "true");
  const [offlineDialogOpen, setOfflineDialogOpen] = useState(false);
  const [offlineTiles, setOfflineTiles] = useState<string[]>([]);
  const [offlineProgress, setOfflineProgress] = useState<{ cached: number; total: number } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [noticeAction, setNoticeAction] = useState<NoticeAction | null>(null);
  const noticeTimerRef = useRef<number | null>(null);
  const offlineDownloadRef = useRef(false);
  const [, setCanInstall] = useState(false);
  const [isStandalone, setIsStandalone] = useState(false);
  const [pwaInstallOpen, setPwaInstallOpen] = useState(false);
  const [installPlatform, setInstallPlatform] = useState<InstallPlatform | null>(null);
  const [manualInstallHelp, setManualInstallHelp] = useState(false);
  const [favorites, setFavorites] = useState<ParkingPlace[]>(() => readLocalStorage(FAVORITES_STORAGE_KEY, []));
  const [favoritesOpen, setFavoritesOpen] = useState(false);
  // P-skiva: nedräkning som överlever omladdning. Varning 10 min innan, notis när tiden går ut.
  const [discTimer, setDiscTimer] = useState<DiscTimer | null>(() => readLocalStorage<DiscTimer | null>(DISC_TIMER_STORAGE_KEY, null));
  const [discEnabled, setDiscEnabled] = useState(readDiscEnabled);
  const [discMinutes, setDiscMinutes] = useState(0);
  // Rutan är ihopfälld tills man trycker på P-skiveknappen. En pågående nedräkning
  // visas ändå, så att tiden inte kan glömmas bort i en stängd ruta.
  const [discOpen, setDiscOpen] = useState(false);
  const discWarnedRef = useRef<number | null>(null);
  const discFiredRef = useRef<number | null>(null);
  const [parkedCar, setParkedCar] = useState<ParkedCar | null>(() => normalizeParkedCar(readLocalStorage<ParkedCar | null>(PARKED_CAR_STORAGE_KEY, null)));
  const [parkedCarOpen, setParkedCarOpen] = useState(false);
  const [parkedCarEditing, setParkedCarEditing] = useState(false);
  const [parkedCarKeepExisting, setParkedCarKeepExisting] = useState(false);
  const [parkedCarNote, setParkedCarNote] = useState("");
  const [parkedCarSpot, setParkedCarSpot] = useState("");
  const [vehicleProfile, setVehicleProfile] = useState<VehicleProfile>(() => readLocalStorage(VEHICLE_PROFILE_STORAGE_KEY, "car"));
  const [vehicleProfileDraft, setVehicleProfileDraft] = useState<VehicleProfile>(() => readLocalStorage(VEHICLE_PROFILE_STORAGE_KEY, "car"));
  const [vehicleProfileOpen, setVehicleProfileOpen] = useState(false);
  const [vehicleReg, setVehicleReg] = useState(() => readLocalStorage(VEHICLE_REG_STORAGE_KEY, ""));
  const [vehicleRegDraft, setVehicleRegDraft] = useState(() => readLocalStorage(VEHICLE_REG_STORAGE_KEY, ""));

  // Nya states för Dark Mode, Kartklick och Sökförslag
  const [darkMode, setDarkMode] = useState(() => localStorage.getItem("parksthlm-dark") === "true");
  const [clickedPosition, setClickedPosition] = useState<LatLng | null>(null);
  const [clickedAddress, setClickedAddress] = useState<string | null>(null);
  const [clickedLoading, setClickedLoading] = useState(false);
  const [searchFocused, setSearchFocused] = useState(false);
  const [resultSort, setResultSort] = useState<ResultSort>("distance");
  const [resultWindow, setResultWindow] = useState({ key: "", limit: RESULTS_PAGE_SIZE });

  // Mobil: anpassa panelens höjd till hela kort så att inget halvt kort klipps vid
  // bottenraden. Listan scrollar som vanligt och panelen får tillbaka full höjd vid
  // taxepanelen eller när listan inte visas.
  useLayoutEffect(() => {
    const panel = document.querySelector<HTMLElement>(".map-panel");
    if (!panel) return;
    const fitList = () => {
      const isMobile = window.matchMedia("(max-width: 860px)").matches;
      const list = panel.querySelector<HTMLElement>(".result-list");
      const foot = panel.querySelector<HTMLElement>(".panel-foot");
      const rows = list ? Array.from(list.querySelectorAll<HTMLElement>(".parking-result")) : [];
      const canFit = Boolean(isMobile && panelOpen && !panelCollapsed && !searchFocused && !filtersOpen && list && foot && rows.length > 0 && rows[0].getBoundingClientRect().height > 0);
      if (!canFit || !list || !foot) {
        panel.classList.remove("has-fitted-list");
        return;
      }
      const previousHeight = panel.style.height;
      panel.style.height = "min(calc(100dvh - 156px - var(--app-top-inset, 0px) - env(safe-area-inset-bottom, 0px)), 700px)";
      const maxPanelHeight = panel.getBoundingClientRect().height;
      panel.style.height = previousHeight;
      const panelTop = panel.getBoundingClientRect().top;
      const listTop = list.getBoundingClientRect().top;
      const footHeight = foot.getBoundingClientRect().height;
      const available = maxPanelHeight - (listTop - panelTop) - footHeight - 1;
      if (available <= 0) {
        panel.classList.remove("has-fitted-list");
        return;
      }
      let sum = 0;
      let count = 0;
      for (const row of rows) {
        const height = row.getBoundingClientRect().height;
        if (height <= 0) continue;
        if (sum + height > available + 0.5) break;
        sum += height;
        count += 1;
      }
      if (count === 0) {
        panel.classList.remove("has-fitted-list");
        return;
      }
      panel.style.setProperty("--fit-list-h", `${Math.round(sum)}px`);
      panel.style.setProperty("--fit-panel-h", `${Math.round((listTop - panelTop) + sum + footHeight + 1)}px`);
      panel.classList.add("has-fitted-list");
    };
    fitList();
    const handleResize = () => fitList();
    window.addEventListener("resize", handleResize);
    window.addEventListener("orientationchange", handleResize);
    let cancelled = false;
    void document.fonts?.ready.then(() => { if (!cancelled) fitList(); });
    return () => {
      cancelled = true;
      window.removeEventListener("resize", handleResize);
      window.removeEventListener("orientationchange", handleResize);
    };
  });
  // Tickar medan en bil är sparad så att nedräkningen och påminnelsen följer klockan.
  const [clock, setClock] = useState(() => Date.now());
  const parkingReminderFiredRef = useRef<number | null>(null);
  const serviceReminderFiredRef = useRef<number | null>(null);

  useEffect(() => {
    routeInfoRef.current = routeInfo;
  }, [routeInfo]);

  useEffect(() => {
    localStorage.setItem(FAVORITES_STORAGE_KEY, JSON.stringify(favorites));
  }, [favorites]);

  useEffect(() => {
    if (parkedCar) localStorage.setItem(PARKED_CAR_STORAGE_KEY, JSON.stringify(parkedCar));
    else localStorage.removeItem(PARKED_CAR_STORAGE_KEY);
  }, [parkedCar]);

  useEffect(() => {
    if (discTimer) localStorage.setItem(DISC_TIMER_STORAGE_KEY, JSON.stringify(discTimer));
    else localStorage.removeItem(DISC_TIMER_STORAGE_KEY);
  }, [discTimer]);

  // Vald P-skivetid följer platsens maxtid när ett nytt platskort öppnas.
  // Saknar platsen maxtid förväljs ingen tid alls (appen får inte låtsas att 2 tim är regeln).
  useEffect(() => {
    if (selectedParking) setDiscMinutes(selectedParking.maxMinutes ?? 0);
    setDiscOpen(false);
  }, [selectedParking?.id]);

  // Klockan som nedräkningen, påminnelsen och Städnatt-filtret räknar mot.
  // Utan sparad bil tickar den glesare – då behövs bara dagsaktuella servicetider.
  useEffect(() => {
    const intervalMs = parkedCar || discTimer ? 20_000 : 60_000;
    const timer = window.setInterval(() => setClock(Date.now()), intervalMs);
    return () => window.clearInterval(timer);
  }, [parkedCar, discTimer]);

  // Poster från äldre tolkningar av föreskriftsdatan läses aldrig mer men tar lagring –
  // rensa dem en gång per start i stället för att låta dem ligga kvar. Detsamma gäller
  // IndexedDB-lagrets formatversion (stora JSON-cachar bor där, inte i localStorage).
  useEffect(() => {
    void ensureIdbVersion();
    const prefix = "parksthlm-stockholm-open-data-";
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith(prefix)) continue;
      const versionInKey = Number(key.match(/-all-v(\d+)$/)?.[1] ?? Number.NaN);
      if (Number.isFinite(versionInKey)) {
        if (versionInKey !== OFFICIAL_DATA_CACHE_VERSION) localStorage.removeItem(key);
        continue;
      }
      try {
        const parsed = JSON.parse(localStorage.getItem(key) ?? "") as { version?: number };
        if (parsed.version !== OFFICIAL_DATA_CACHE_VERSION) localStorage.removeItem(key);
      } catch {
        localStorage.removeItem(key);
      }
    }
  }, []);

  const parkedCarTariff = parkedCar && isTariffId(parkedCar.tariff) ? parkedCar.tariff : null;
  const parkedCarMoment = useMemo(() => new Date(clock), [clock]);
  const parkedCarPrice = useMemo(
    () => (parkedCarTariff ? getCurrentPrice(parkedCarTariff, parkedCarMoment) : null),
    [parkedCarMoment, parkedCarTariff],
  );
  const parkedCarChange = useMemo(
    () => (parkedCarTariff ? nextPriceChange(parkedCarTariff, parkedCarMoment) : null),
    [parkedCarMoment, parkedCarTariff],
  );
  // Bara taxor med en gratisperiod har något att påminna om.
  const parkedCarFreeBoundary = useMemo(
    () => (parkedCarTariff ? nextFreeBoundary(parkedCarTariff, parkedCarMoment) : null),
    [parkedCarMoment, parkedCarTariff],
  );
  const parkedCarStatus = useMemo(() => {
    if (!parkedCar) return null;
    if (!parkedCarPrice) {
      return parkedCar.priceLabel
        ? "Fast avgift enligt platsen – kontrollera skyltningen på gatan."
        : "Taxan är inte karterad här – kontrollera skyltningen på gatan.";
    }
    if (!parkedCarChange) return "Samma avgift dygnet runt.";
    const when = `${formatClock(parkedCarChange.at)} om ${formatDuration(parkedCarChange.at.getTime() - clock)}`;
    if (parkedCarPrice.amount === 0) return `Avgift ${parkedCarChange.amount} kr/tim börjar ${when}.`;
    if (parkedCarChange.amount === 0) return `Gratis parkering från ${when}.`;
    return `Avgiften ändras till ${parkedCarChange.amount} kr/tim ${when}.`;
  }, [clock, parkedCar, parkedCarChange, parkedCarPrice]);

  // Synka Dark Mode i DOM:en
  useEffect(() => {
    localStorage.setItem("parksthlm-dark", String(darkMode));
    if (darkMode) {
      document.documentElement.classList.add("dark");
    } else {
      document.documentElement.classList.remove("dark");
    }
    // Håll webbläsarens/telefonens färg överens med appens tema.
    document.querySelector('meta[name="theme-color"]')
      ?.setAttribute("content", darkMode ? "#0b1119" : "#1266ee");
  }, [darkMode]);

  // Den inbyggda appens statusrad: text som syns mot kartan i valt tema.
  useEffect(() => {
    void setNativeStatusBar(darkMode);
  }, [darkMode]);

  // Android WebView skalar all text med telefonens textstorlek. Menyns korta
  // hjälpetiketter ska behålla sin kompakta storlek även vid 200 %, annars klipps
  // de och menyraden tappar formen. Mät skalan och kompensera i CSS.
  useEffect(() => {
    const updateTextScale = () => {
      const probe = document.createElement("span");
      probe.textContent = "M";
      probe.style.cssText =
        "position:absolute;left:-9999px;top:0;font-size:100px;line-height:1;visibility:hidden;pointer-events:none;";
      document.body.appendChild(probe);
      const height = probe.getBoundingClientRect().height;
      probe.remove();
      const scale = height > 0 ? height / 100 : 1;
      document.documentElement.style.setProperty("--app-text-scale", String(scale));
    };
    updateTextScale();
    window.addEventListener("resize", updateTextScale);
    return () => window.removeEventListener("resize", updateTextScale);
  }, []);

  // Skalet runt webbvyn i den inbyggda appen: startbilden tas bort när appen är redo.
  useEffect(() => {
    void initNativeShell();
  }, []);

  // Skapa virtuell parkeringsplats för klickad koordinat för rutt/navigering
  const clickedPlace = useMemo<ParkingPlace | null>(() => {
    if (!clickedPosition) return null;
    const tariffLookup = tariffAtPosition(clickedPosition);
    return {
      id: "clicked-pos",
      name: clickedAddress || "Vald kartposition",
      address: clickedAddress ? `${clickedPosition[0].toFixed(5)}, ${clickedPosition[1].toFixed(5)}` : "Position på kartan",
      area: tariffLookup ? `Stockholm · Taxa ${tariffLookup.tariff}` : "Stockholm",
      lat: clickedPosition[0],
      lng: clickedPosition[1],
      kind: "street",
      tariff: tariffLookup?.tariff ?? null,
      free: false,
      priceText: tariffLookup ? getCurrentPrice(tariffLookup.tariff).label : "Pris ej verifierat",
      note: tariffLookup
        ? tariffLookup.street
          ? `Taxa ${tariffLookup.tariff} enligt gatumarkeringen för ${tariffLookup.street}. Kontrollera alltid skylten på plats.`
          : `Taxa ${tariffLookup.tariff} enligt Stockholms stads taxeområde för den här punkten. Kontrollera alltid skylten på plats.`
        : "Punkten ligger utanför de karterade taxeområdena. Kontrollera alltid skyltar och betalningsapp på plats.",
      source: "local"
    };
  }, [clickedPosition, clickedAddress]);
  const clickedNavigation = clickedPlace ? navigationLinks(clickedPlace.lat, clickedPlace.lng) : null;
  const clickedTariff = clickedPlace?.tariff ?? null;
  const clickedPriceNow = clickedPlace ? resolvePriceNow(clickedPlace, new Date(clock)) : null;

  const showNotice = useCallback((message: string, action: NoticeAction | null = null) => {
    setNotice(message);
    setNoticeAction(action);
    // En notis med åtgärd ligger kvar lite längre, så att Ångra hinns med.
    if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = window.setTimeout(() => {
      setNotice(null);
      setNoticeAction(null);
      noticeTimerRef.current = null;
    }, action ? 6500 : 3600);
  }, []);

  const clearNotice = useCallback(() => {
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current);
      noticeTimerRef.current = null;
    }
    setNotice(null);
    setNoticeAction(null);
  }, []);

  // Det finns ingen serverbaserad push i den här versionen, så påminnelsen skapas medan
  // appen körs. På webben blir den en webbläsarnotis, i den inbyggda appen en riktig
  // systemnotis från iOS (se src/native.ts).
  const notifyParkedCar = useCallback((message: string, tag: string) => {
    showNotice(message);
    void showNotification("Din parkerade bil", message, tag);
  }, [showNotice]);

  // Påminnelse: avgiftsändringar som rör gratis parkering är de som betyder något –
  // antingen att gratisperioden tar slut eller att den börjar.
  useEffect(() => {
    if (!parkedCar?.reminder || !parkedCarTariff) return;
    const lead = reminderLeadOf(parkedCar);
    const now = new Date(clock);
    const boundary = nextFreeBoundary(parkedCarTariff, now);
    if (!boundary) return;
    const minutesLeft = (boundary.at.getTime() - now.getTime()) / 60_000;
    if (minutesLeft > lead || minutesLeft < 0) return;
    if (parkingReminderFiredRef.current === boundary.at.getTime()) return;
    parkingReminderFiredRef.current = boundary.at.getTime();
    const message = boundary.amount === 0
      ? `Gratis parkering från ${formatClock(boundary.at)}.`
      : `Avgiften börjar ${formatClock(boundary.at)} med ${boundary.amount} kr/tim – flytta bilen eller betala.`;
    notifyParkedCar(message, "parksthlm-parked-car");
  }, [clock, notifyParkedCar, parkedCar, parkedCarTariff]);

  const fetchNearbyOsmParking = useCallback(async (scope: AreaScope) => {
    const [lat, lng] = scope.center;
    const radiusMeters = Math.round(scope.radiusKm * 1000);
    const cacheKey = `parksthlm-osm-nearby-${lat.toFixed(3)}-${lng.toFixed(3)}-${Math.round(radiusMeters / 250) * 250}`;
    const cached = await readJsonCache<{ timestamp: number; places: ParkingPlace[] }>(cacheKey);
    if (cached && Array.isArray(cached.places) && Date.now() - cached.timestamp < 6 * 60 * 60 * 1000) {
      setAllParking((previous) => mergePlacesById(previous, cached.places));
      return;
    }
    if (!navigator.onLine) return;
    const around = `around:${radiusMeters},${lat},${lng}`;
    const query = `[out:json][timeout:25];(nwr["amenity"="parking"](${around});nwr["amenity"="parking_entrance"](${around});nwr["amenity"="parking_space"](${around});nwr["amenity"="charging_station"](${around}););out center tags;`;
    const payload = await fetchOverpass(query);
    const byId = new Map<string, ParkingPlace>();
    parseOsmParking(payload).forEach((place) => byId.set(place.id, place));
    const places = [...byId.values()];
    setAllParking((previous) => mergePlacesById(previous, places));
    void writeJsonCache(cacheKey, { timestamp: Date.now(), places });
  }, []);

  const fetchGlobalOsmParking = useCallback(async (dataset: "garage" | "free") => {
    if (loadedGlobalOsmRef.current.has(dataset)) return 0;
    loadedGlobalOsmRef.current.add(dataset);
    // Den paketerade OSM-filen innehåller redan hela Stockholm (både garage och gratis).
    // Vi undviker därför en långsam Overpass-fråga för hela staden; endast en färsk cache
    // från en tidigare hämtning läggs till om den finns.
    const cacheKey = `parksthlm-osm-global-${dataset}-v3`;
    const cached = await readJsonCache<{ timestamp: number; places: ParkingPlace[] }>(cacheKey);
    if (cached && Array.isArray(cached.places) && Date.now() - cached.timestamp < 24 * 60 * 60 * 1000) {
      setAllParking((previous) => mergePlacesById(previous, cached.places));
      return cached.places.length;
    }
    return 0;
  }, []);

  const fetchApiParking = useCallback(async (force = false): Promise<boolean> => {
    const CACHE_KEY = "parksthlm-api-v10";
    if (!force) {
      const cached = await readJsonCache<{ timestamp: number; places: ParkingPlace[]; version?: number }>(CACHE_KEY);
      if (cached) {
        if (cached.version !== 10) {
          void deleteJsonCache(CACHE_KEY);
        } else {
          if (Array.isArray(cached.places)) setAllParking((prev) => replaceSource(prev, "api", cached.places));
          if (Date.now() - cached.timestamp < 24 * 60 * 60 * 1000 || !navigator.onLine) return true;
        }
      }
    }
    if (!navigator.onLine) return false;
    try {
      const payload = await fetchJsonWithBundledFallback("/api/stockholm-parking", "stockholm-parking.json");
      const places = parseApiParking(payload);
      setAllParking((prev) => replaceSource(prev, "api", places));
      void writeJsonCache(CACHE_KEY, { timestamp: Date.now(), version: 10, places });
      return true;
    } catch {
      return false;
    }
  }, []);

  const fetchBundledOsmParking = useCallback(async () => {
    for (const url of bundledDataUrls("osm-parking.json")) {
      try {
        const res = await fetch(url);
        if (!res.ok) continue;
        const payload: unknown = await res.json();
        const places = parseOsmParking(payload);
        if (places.length > 0) {
          setAllParking((previous) => mergePlacesById(previous, places));
          return;
        }
      } catch (error) {
        console.warn("[ParkiSthlm:OSM] Kunde inte läsa förpaketerad osm-parking.json:", url, error);
      }
    }
  }, []);

  const fetchOfficialRuleParking = useCallback(async (rules: OfficialRule[], scope: AreaScope) => {
    if (!navigator.onLine) return;
    const radiusMeters = Math.round(scope.radiusKm * 1000);
    const scopeKey = `${scope.center[0].toFixed(3)}-${scope.center[1].toFixed(3)}-${radiusMeters}`;
    const results = await Promise.all(rules.map(async (rule): Promise<ParkingPlace[]> => {
      // Hela stadens föreskrifter är redan inlästa vid start. Då räcker områdesfiltret
      // i listan – att läsa om 12 MB föreskrifter igen gjorde varje områdessökning tung.
      if (loadedGlobalRulesRef.current.has(rule)) return [];
      const cacheKey = `parksthlm-stockholm-open-data-${rule}-${scopeKey}`;
      const cached = await readJsonCache<{ timestamp: number; places: ParkingPlace[]; version?: number }>(cacheKey);
      // Versionen höjs när tolkningen av föreskrifterna ändras, så att gamla cachade poster rensas.
      if (cached?.version === OFFICIAL_DATA_CACHE_VERSION && Array.isArray(cached.places) && Date.now() - cached.timestamp < 24 * 60 * 60 * 1000) {
        return cached.places;
      }
      try {
        const params = new URLSearchParams({
          lat: String(scope.center[0]),
          lng: String(scope.center[1]),
          radius: String(radiusMeters),
        });
        const payload = await fetchJsonWithBundledFallback(
          `/api/stockholm-open-data/${rule}?${params}`,
          `${rule}.json`,
        );
        const places = parseOfficialRuleParking(payload, rule).filter((place) => isWithinArea(place, scope));
        void writeJsonCache(cacheKey, { timestamp: Date.now(), version: OFFICIAL_DATA_CACHE_VERSION, places });
        return places;
      } catch {
        return [];
      }
    }));
    const incoming = results.flat();
    if (incoming.length > 0) setAllParking((previous) => mergePlacesById(previous, incoming));
  }, []);

  const fetchAllOfficialRuleParking = useCallback(async (rules: OfficialRule[]) => {
    const missingRules = rules.filter((rule) => !loadedGlobalRulesRef.current.has(rule));
    if (missingRules.length === 0) return rules.reduce((sum, rule) => sum + (globalRuleCountsRef.current.get(rule) ?? 0), 0);
    const results = await Promise.all(missingRules.map(async (rule) => {
      const cacheKey = `parksthlm-stockholm-open-data-${rule}-all-v${OFFICIAL_DATA_CACHE_VERSION}`;
      const cached = await readJsonCache<{ timestamp: number; places: ParkingPlace[] }>(cacheKey);
      if (cached && Array.isArray(cached.places) && Date.now() - cached.timestamp < 24 * 60 * 60 * 1000) {
        loadedGlobalRulesRef.current.add(rule);
        globalRuleCountsRef.current.set(rule, cached.places.length);
        return cached.places;
      }

      const payload = await fetchJsonWithBundledFallback(
        `/api/stockholm-open-data/${rule}?all=true`,
        `${rule}.json`,
      );
              const places = parseOfficialRuleParking(payload, rule);
        loadedGlobalRulesRef.current.add(rule);
        globalRuleCountsRef.current.set(rule, places.length);
        void writeJsonCache(cacheKey, { timestamp: Date.now(), places });
        return places;
    }));
          const places = results.flat();
      setAllParking((previous) => replaceOfficialRules(previous, missingRules, places));
      return rules.reduce((sum, rule) => sum + (globalRuleCountsRef.current.get(rule) ?? 0), 0);
  }, []);

  const fetchEvCharging = useCallback(async () => {
    // OSM-laddstationer hämtas inte med en långsam Overpass-fråga vid varje kategori.
    // Open Charge Map och NOBIL täcker ladddata; en färdig cache används om den finns.
    const key = "parksthlm-ev-v5";
    const cached = await readJsonCache<{ timestamp: number; places: ParkingPlace[]; version?: number }>(key);
    if (cached && Array.isArray(cached.places) && Date.now() - cached.timestamp < 24 * 60 * 60 * 1000) {
      setAllParking((prev) => replaceSource(prev, "osm-ev", cached.places));
    }
    return true;
  }, []);

  const fetchOcmCharging = useCallback(async (): Promise<boolean> => {
    if (!navigator.onLine) return false;
    const key = "parksthlm-ocm-v9";
    const cached = await readJsonCache<{ timestamp: number; places: ParkingPlace[]; version?: number }>(key);
    // OCM-stationer läggs in som egna poster och slås ihop med parkeringen i dedupliceringen.
    // De injiceras aldrig i andra poster (det gav dubbelräknade uttag och ladddata på gatuparkering).
    if (cached?.version === 8 && Array.isArray(cached.places)) {
      setAllParking((prev) => replaceSource(prev, "ocm", cached.places));
      if (Date.now() - cached.timestamp < 24 * 60 * 60 * 1000) return true;
    }
    try {
      const payload = await fetchJsonWithBundledFallback("/api/open-charge-map", "open-charge-map.json");
      const ocmPlaces = parseOcmParking(payload);
      setAllParking((prev) => replaceSource(prev, "ocm", ocmPlaces));
      void writeJsonCache(key, { timestamp: Date.now(), version: 8, places: ocmPlaces });
      return true;
    } catch { return false; }
  }, []);

  const fetchNobilCharging = useCallback(async (): Promise<boolean> => {
    if (!navigator.onLine) return false;
    const key = "parksthlm-nobil-v6";
    const cached = await readJsonCache<{ timestamp: number; places: ParkingPlace[]; version?: number }>(key);
    if (cached?.version === 6 && Array.isArray(cached.places)) {
      setAllParking((prev) => replaceSource(prev, "nobil", cached.places));
      if (Date.now() - cached.timestamp < 60 * 60 * 1000) return true;
    }

    try {
      const payload = await fetchJsonWithBundledFallback("/api/nobil", "nobil.json", { method: "POST" });
      const places = parseNobilParking(payload);
      setAllParking((prev) => replaceSource(prev, "nobil", places));
      void writeJsonCache(key, { timestamp: Date.now(), version: 6, places });
      return true;
    } catch {
      // Cached NOBIL data is retained if the provider cannot be reached.
      return false;
    }
  }, []);

  useEffect(() => {
    recordAppLaunch();
    let cancelled = false;
    setBootLoading(true);
    preferBundledSnapshot = true;
    void Promise.allSettled([
      fetchApiParking(),
      fetchBundledOsmParking(),
      fetchAllOfficialRuleParking(["ptillaten", "prorelsehindrad", "pmotorcykel"]),
      fetchEvCharging(),
      fetchOcmCharging(),
      fetchNobilCharging(),
    ]).then((results) => {
      // I React StrictMode avbryts första körningen – låt då den aktiva körningen äga
      // flaggan så att dess sena anrop också läser den paketerade ögonblicksbilden.
      if (cancelled) return;
      preferBundledSnapshot = false;
      setLastUpdatedAt(Date.now());
      const failed = results.some((result) => result.status === "rejected" || (result.status === "fulfilled" && result.value === false));
      setDataMode(failed ? "saved" : "live");
      setBootLoading(false);
    });
    return () => { cancelled = true; };
  }, [fetchApiParking, fetchBundledOsmParking, fetchAllOfficialRuleParking, fetchEvCharging, fetchOcmCharging, fetchNobilCharging]);

  useEffect(() => {
    const handleOnline = () => {
      setOnline(true);
      void fetchApiParking().then((ok) => { if (ok) setLastUpdatedAt(Date.now()); });
    };
    const handleOffline = () => setOnline(false);
    let lastAutoRefresh = 0;
    const refreshLive = () => {
      if (document.visibilityState !== "visible" || !navigator.onLine) return;
      if (Date.now() - lastAutoRefresh < 60_000) return;
      lastAutoRefresh = Date.now();
      // Tvinga färsk hämtning så Live-siffran inte stannar kvar på gammal cache.
      void fetchApiParking(true).then((ok) => {
        if (ok) {
          setLastUpdatedAt(Date.now());
          setDataMode("live");
        }
      });
    };
    const autoRefresh = window.setInterval(refreshLive, 60_000);
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    window.addEventListener("focus", refreshLive);
    return () => {
      window.clearInterval(autoRefresh);
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
      window.removeEventListener("focus", refreshLive);
    };
  }, [fetchApiParking]);

  useEffect(() => {
    const isStandaloneMode = window.matchMedia("(display-mode: standalone)").matches ||
                          (window.navigator as Navigator & { standalone?: boolean }).standalone === true;
    // Den inbyggda appen är redan installerad – den ska aldrig be om att bli tillagd på
    // hemmaskärmen, och dess yta räknas som standalone.
    const nativeApp = isNativeApp();
    setIsStandalone(isStandaloneMode || nativeApp);

    const shouldOfferInstall = false;
    const openInstallPrompt = () => {
      setCanInstall(true);
      setInstallPlatform(isIosDevice() ? "ios" : "android");
      setManualInstallHelp(false);
      setPwaInstallOpen(true);
    };
    let promptFallbackTimer: number | undefined;
    if (shouldOfferInstall) {
      openInstallPrompt();
    }

    // Check if inline script already captured the event before React mounted
    if ((window as any).__ipp) {
      deferredPromptRef.current = (window as any).__ipp as BeforeInstallPromptEvent;
      setCanInstall(true);
    }

    const handleBeforeInstallPrompt = (e: Event) => {
      e.preventDefault();
      deferredPromptRef.current = e as BeforeInstallPromptEvent;
      setCanInstall(true);
      setManualInstallHelp(false);
      if (shouldOfferInstall) openInstallPrompt();
    };

    const handleAppInstalled = () => {
      deferredPromptRef.current = null;
      setCanInstall(false);
      setIsStandalone(true);
      setPwaInstallOpen(false);
      showNotice("Appen installerad!");
    };

    window.addEventListener("beforeinstallprompt", handleBeforeInstallPrompt);
    window.addEventListener("appinstalled", handleAppInstalled);

    if (shouldOfferInstall) {
      promptFallbackTimer = window.setTimeout(() => {
        if (deferredPromptRef.current || isStandaloneMode || hasRecentPwaInstallDismissal()) return;
        openInstallPrompt();
      }, 1200);
    }

    return () => {
      window.removeEventListener("beforeinstallprompt", handleBeforeInstallPrompt);
      window.removeEventListener("appinstalled", handleAppInstalled);
      if (promptFallbackTimer) window.clearTimeout(promptFallbackTimer);
    };
  }, []);

  useEffect(() => {
    if (!pwaInstallOpen) return;

    const focusInstallAction = window.requestAnimationFrame(() => installActionRef.current?.focus());
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") dismissPwaInstall();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.cancelAnimationFrame(focusInstallAction);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [pwaInstallOpen]);

  useEffect(() => {
    if (!mapNodeRef.current || mapRef.current) return;
    let cancelled = false;

    const map = new MapLibreMap({
      container: mapNodeRef.current,
      style: OSM_RASTER_STYLE,
      center: toLngLat(STOCKHOLM_CENTER),
      zoom: 13,
      minZoom: 10,
      maxZoom: 19,
      maxPitch: 60,
      pitch: 0,
      bearing: 0,
      attributionControl: { compact: true },
      fadeDuration: 0,
      // På webben undefined (service workern sköter offline-kartan), i den inbyggda appen
      // en krok som läser sparade kartrutor från telefonens IndexedDB.
      transformRequest: nativeTileRequestTransform(),
    });
    mapRef.current = map;
    applyMap3dInteractions(map, map3dRef.current);

    map.on("load", () => {
      if (cancelled) return;
      // Basvägar som syns även offline under de cachade kartrutorna.
      const baseFeatures: GeoFeature[] = OFFLINE_BASE_ROADS.map((positions) => ({
        type: "Feature",
        properties: {},
        geometry: { type: "LineString", coordinates: positions.map(toLngLat) },
      }));
      // De gamla vita basvägarna (offline-base) ritas inte längre över kartan – de låg kvar
      // som vita linjer även i tomma sökresultat. Kartrutorna visar vägarna själva.
      void baseFeatures;

      // Taxeområdena ritas som rena bakgrundslager. Polygontäcken ligger ovanpå nästan hela
      // innerstaden, så om de fångade klick gick det inte att sätta den röda kartmarkören där.
      // Reglerna för ett område nås i stället via taxemärket i kortet för vald kartposition.
      const closeRing = (ring: LatLng[]) => {
        const coords = ring.map(toLngLat);
        const first = coords[0];
        const last = coords[coords.length - 1];
        if (first && last && (first[0] !== last[0] || first[1] !== last[1])) coords.push([...first] as [number, number]);
        return coords;
      };
      const taxFeatures: GeoFeature[] = [...TAX_AREAS]
        .sort((a, b) => b.tariff - a.tariff)
        .flatMap((area) => area.polygons.map((polygon, polygonIndex) => ({
          type: "Feature" as const,
          properties: { color: TARIFFS[area.tariff].color, areaId: `${area.id}-${polygonIndex + 1}` },
          geometry: {
            type: "Polygon" as const,
            coordinates: [closeRing(polygon.outer), ...polygon.holes.map(closeRing)],
          },
        })));
      map.addSource("tax-areas", { type: "geojson", data: { type: "FeatureCollection", features: taxFeatures } });
      map.addLayer({ id: "tax-fill", type: "fill", source: "tax-areas", paint: { "fill-color": ["get", "color"], "fill-opacity": 0.24 } });
      map.addLayer({ id: "tax-line", type: "line", source: "tax-areas", paint: { "line-color": ["get", "color"], "line-width": 1.8, "line-opacity": 0.88 } });

      // Föreskriftslinjer (gatusträckor) – datan fylls på av effekten nedan.
      map.addSource("street-rules", { type: "geojson", data: emptyFeatureCollection() });
      map.addLayer({ id: "street-casing", type: "line", source: "street-rules", paint: { "line-color": "#ffffff", "line-width": ["case", [">", ["get", "wide"], 0], 8, 7], "line-opacity": 0.9 } });
      map.addLayer({ id: "street-main", type: "line", source: "street-rules", paint: { "line-color": ["get", "color"], "line-width": ["case", [">", ["get", "wide"], 0], 4.8, 3.6], "line-opacity": 0.92 } });

      // GPS-noggrannhet som fylld cirkel runt positionen.
      map.addSource("accuracy", { type: "geojson", data: emptyFeatureCollection() });
      map.addLayer({ id: "accuracy-fill", type: "fill", source: "accuracy", paint: { "fill-color": "#3478f6", "fill-opacity": 0.08 } });

      // Rutten ritas ovanpå allt annat kartinnehåll.
      map.addSource("route", { type: "geojson", data: emptyFeatureCollection() });
      map.addLayer({ id: "route-casing", type: "line", source: "route", paint: { "line-color": "#ffffff", "line-width": 10, "line-opacity": 0.92 } });
      map.addLayer({ id: "route-line", type: "line", source: "route", paint: { "line-color": "#1266ee", "line-width": 6, "line-opacity": 1 } });

      mapReadyRef.current = true;
      setMapSettled(true);
      setMapReady(true);
    });

    // Klick på en föreskriftslinje öppnar platsen – linjerna ligger över taxepolygonerna.
    map.on("click", "street-main", (event) => {
      const id = (event.features?.[0]?.properties as { id?: string } | undefined)?.id;
      const place = id ? streetPlaceByIdRef.current.get(id) : undefined;
      if (!place) return;
      setSelectedZone(null);
      setClickedPosition(null);
      setSelectedParking(place);
    });

    let reverseController: AbortController | null = null;
    map.on("click", (event) => {
      const pos: LatLng = toLatLng(event.lngLat);
      
      setSelectedZone(null);
      setSelectedParking(null);
      setClickedPosition(pos);
      setClickedAddress(null);
      setSearchFocused(false);
      
      if (window.navigator.onLine) {
        setClickedLoading(true);
        // Ett nytt klick avbryter det förra anropet så att ett gammalt svar inte skriver över.
        reverseController?.abort();
        const controller = new AbortController();
        reverseController = controller;
        fetch(`https://nominatim.openstreetmap.org/reverse?lat=${pos[0]}&lon=${pos[1]}&format=jsonv2&zoom=18&accept-language=${lang}`, { signal: controller.signal })
          .then((res) => {
            if (!res.ok) throw new Error("reverse-geocoding-failed");
            return res.json();
          })
          .then((data) => {
            if (controller.signal.aborted) return;
            const address = data.address;
            const road = address.road || address.pedestrian || address.suburb || address.village || data.display_name.split(",")[0];
            setClickedAddress(road || "Klickad position");
          })
          .catch((error) => {
            if (error?.name === "AbortError") return;
            setClickedAddress("Klickad position");
          })
          .finally(() => {
            if (reverseController === controller) setClickedLoading(false);
          });
      } else {
        setClickedAddress("Klickad position (offline)");
      }
    });

    map.on("moveend", () => {
      const nextCenter = toLatLng(map.getCenter());
      setViewCenter(nextCenter);
      setMapReferenceCenter(nextCenter);
      setMapZoom(map.getZoom());
      setMapSettled(true);
      if (userDraggedMapRef.current) {
        userDraggedMapRef.current = false;
        setMapViewDirty(true);
      }
    });

    // Mobil: när man drar/panorerar kartan fälls sökpanelen upp så att kartan blir större.
    // Programmatiska kameraändringar (flyTo/easeTo) saknar originalEvent och rör inte panelen.
    map.on("movestart", (event) => {
      setMapSettled(false);
      if (!event.originalEvent) return;
      userDraggedMapRef.current = true;
      if (!window.matchMedia("(max-width: 860px)").matches) return;
      setPanelCollapsed(true);
    });

    // Körlägets zoom ("höjden") ska ligga kvar tills användaren ändrar den själv –
    // spara den så att nästa körning startar på samma höjd.
    map.on("zoomend", () => {
      if (routeInfoRef.current?.tracking) {
        const zoom = map.getZoom();
        drivingZoomRef.current = zoom;
        try {
          localStorage.setItem(DRIVING_ZOOM_KEY, String(zoom));
        } catch {
          /* lagring saknas – kör vidare utan att spara */
        }
      }
    });

    window.setTimeout(() => map.resize(), 100);
    return () => {
      cancelled = true;
      map.remove();
      mapRef.current = null;
      mapReadyRef.current = false;
      removeAllMarkers(parkingMarkersRef.current);
      clickMarkerRef.current?.remove();
      clickMarkerRef.current = null;
      searchMarkerRef.current?.remove();
      searchMarkerRef.current = null;
      parkedCarMarkerRef.current?.remove();
      parkedCarMarkerRef.current = null;
      userMarkerRef.current?.remove();
      userMarkerRef.current = null;
      setMapReady(false);
    };
  }, []);

  // 2D/3D-läge: slå på/av rotation och lutning med gester. Stängs 3D av rätas
  // kartan upp direkt – nästa GPS-uppdatering i körläge håller den sedan platt.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    map3dRef.current = map3dEnabled;
    applyMap3dInteractions(map, map3dEnabled);
    if (!map3dEnabled) map.easeTo({ pitch: 0, bearing: 0, duration: 300 });
  }, [map3dEnabled, mapReady]);

  const setMap3d = (enabled: boolean) => {
    setMap3dEnabled(enabled);
    writeMap3dEnabled(enabled);
    showNotice(enabled ? "3D-karta på – luta och vrid med två fingrar" : "2D-karta på – platt karta norr-upp");
  };

  // Hantera klickad markör på kartan reaktivt
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    clickMarkerRef.current?.remove();
    clickMarkerRef.current = null;
    if (clickedPosition) {
      const element = makeMarkerElement("click-marker-wrap", '<div class="click-marker"></div>');
      clickMarkerRef.current = new MapLibreMarker({ element, anchor: "bottom" })
        .setLngLat(toLngLat(clickedPosition))
        .addTo(map);
    }
  }, [clickedPosition, mapReady]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    searchMarkerRef.current?.remove();
    searchMarkerRef.current = null;
    if (!searchPosition) return;
    const element = makeMarkerElement("search-marker-wrap", '<div class="search-marker" aria-label="Sökt adress"></div>');
    searchMarkerRef.current = new MapLibreMarker({ element, anchor: "bottom" })
      .setLngLat(toLngLat(searchPosition))
      .addTo(map);
  }, [searchPosition, mapReady]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    parkedCarMarkerRef.current?.remove();
    parkedCarMarkerRef.current = null;
    if (!parkedCar) return;
    // Avståndet står på markören bara när vi vet var användaren är – annars vore det en gissning.
    const distanceLabel = userPosition
      ? formatDistance(distanceKm(userPosition, [parkedCar.lat, parkedCar.lng]))
      : undefined;
    const { className, html } = parkedCarIcon(distanceLabel);
    const element = makeMarkerElement(className, html);
    element.addEventListener("click", (event) => {
      event.stopPropagation();
      setParkedCarOpen(true);
    });
    // Nålen längst ner på markören (se .parked-car-marker) ska peka på bilen.
    parkedCarMarkerRef.current = new MapLibreMarker({ element, anchor: "bottom", offset: [0, 6] })
      .setLngLat(toLngLat([parkedCar.lat, parkedCar.lng]))
      .addTo(map);
  }, [parkedCar, userPosition, mapReady]);

  const distanceRef = useMemo(
    () =>
      resolveDistanceReference({
        searchPosition,
        searchLabel,
        userPosition,
        mapReferenceCenter,
      }),
    [mapReferenceCenter, searchLabel, searchPosition, userPosition],
  );
  const focusPosition = distanceRef.point;
  const hasOfficialStreetData = allParking.some((place) => place.id.startsWith("stockholm-open-data-ptillaten-"));
  const displayParking = useMemo(() => {
    // Håll tjänsten inom Stockholms kommun. Ogiltiga koordinater och platser utanför
    // kommungränsen (Solna, Nacka, Sollentuna, Märsta m.fl.) visas aldrig.
    const inStockholm = allParking
      .filter((place) =>
        isValidCoordinate(place.lat, place.lng)
        && !isTestOrJunkPlace(place.name, place.operator)
        // Generiska kort utan adress ("Garage i Stockholm", "Kungsholmen (adress saknas)",
        // "Garage 12") är dubbletter/skräp. Riktiga laddplatser/garage med namn får behålla
        // sin post även om adressfältet saknas, så de kan slås ihop med rätt källa.
        && !(/adress saknas|address missing/i.test(place.address)
          && (/adress saknas|address missing/i.test(place.name)
            || /^(?:garage(?:\s+(?:i\s+\w+|\d+))?|kungsholmen|södermalm|sodermalm|norrmalm|östermalm|ostermalm|vasastaden|gamla stan|hotell|kundparkering|handikappsparkering|gästparkering|personalparkering|parkeringsplats|bilparkering|q[\s-]?park|europark|stockholms stads? (?:parkering|parkerings)(?:\s+ab)?|stockholms stad(?: parkering)?|infartsparkering(?:\s+stockholms stad)?|parkering \d+|green storage|p[\s-]?hus|parkeringsgarage)\b/i.test(place.name.trim())))
        && !isNonStockholmTown(place.area)
        && !mentionsFarOutsideStockholm(`${place.name} ${place.address} ${place.area}`)
        && (isInsideStockholm(place.lat, place.lng)
          || Boolean(place.positions?.some(([lat, lng]) => isInsideStockholm(lat, lng)))),
      )
      .map((place) => {
        const name = stripMissingAddressNote(fixKnownTypos(place.name));
        const operator = place.operator ? canonicalOperatorName(fixKnownTypos(place.operator)) : undefined;
        const address = fixKnownTypos(place.address);
        const area = normalizeTownCase(fixKnownTypos(place.area));
        const typeLabel = place.typeLabel ? normalizeRuleTypeLabel(fixKnownTypos(place.typeLabel)) : place.typeLabel;
        // Q-Park driver garage – felmärkta ytor från öppna data rättas till garage.
        const kind = place.kind === "surface" && /\bQ-Park\b/i.test(`${name} ${operator ?? ""}`) ? "garage" : place.kind;
        return { ...place, name, operator, address, area, typeLabel, kind };
      });
    const enriched = addNearbyStreetAddresses(inStockholm);
    const hasOfficial = enriched.some((place) => place.id.startsWith("stockholm-open-data-ptillaten-"));
    // Generiska OSM-punkter ("Parkering i Stockholm", "Nära Slottskajen") saknar adress och
    // kan ha en annan taxa än stadens föreskrift. De tas bort när officiella gaturregler finns.
    const genericOsmName = /^(parkering i stockholm|parkering|gatuparkering|markparkering|parkeringsgarage|parkeringshus|parkeringsplats)$/i;
    const synthesizedAddress = /^nära\s|adress saknas|address missing/i;
    const withoutGenericOsm = hasOfficial
      ? enriched.filter((place) => !(
        place.source === "osm"
        && genericOsmName.test(place.name.trim())
        && (place.kind === "street" || synthesizedAddress.test(place.address))
      ))
      : enriched;
    return dedupePlacesUnified(withoutGenericOsm);
  }, [allParking]);
  const serviceTonightByPlace = useMemo(() => {
    if (!serviceTonightOnly) return null;
    const now = new Date(clock);
    const occurrences = new Map<string, ServiceOccurrence>();
    displayParking.forEach((place) => {
      if (!place.serviceText) return;
      const occurrence = nextServiceOccurrence(place.serviceText, now, SERVICE_TONIGHT_HOURS);
      if (occurrence) occurrences.set(place.id, occurrence);
    });
    return occurrences;
  }, [clock, displayParking, serviceTonightOnly]);
  const residentDistricts = useMemo(() => {
    const districts = new Set<string>();
    displayParking.forEach((place) => {
      if (isResidentPermitPlace(place)) districts.add(officialDistrictOf(place));
    });
    return [...districts].sort((first, second) => first.localeCompare(second, "sv"));
  }, [displayParking]);
  const evOperatorsList = useMemo(() => {
    const ops = new Set<string>();
    displayParking.forEach((place) => {
      if (hasEvCharging(place) && place.operator) ops.add(place.operator);
    });
    return [...ops].sort((a, b) => a.localeCompare(b, "sv"));
  }, [displayParking]);
  const filterCriteria = useMemo(
    () => ({
      category,
      vehicleProfile,
      cleaningSoonOnly: serviceTonightOnly,
      evConnector,
      evMinPower,
      evOperator,
      evFreeOnly,
      freeOnly,
      residentDistrict,
      includeRestricted,
      areaScope,
      limitToArea,
      now: new Date(clock),
      isCleaningSoon: (place: ParkingPlace) => Boolean(serviceTonightByPlace?.has(place.id)),
      isResidentPlace: isResidentPermitPlace,
    }),
    [areaScope, category, clock, evConnector, evFreeOnly, evMinPower, evOperator, freeOnly, includeRestricted, limitToArea, residentDistrict, serviceTonightByPlace, serviceTonightOnly, vehicleProfile],
  );
  const baseEligibleParking = useMemo(
    () => displayParking.filter((place) => !(hasOfficialStreetData && place.source === "local" && place.kind === "street")),
    [displayParking, hasOfficialStreetData],
  );
  const filteredParking = useMemo(
    () => (bootLoading ? [] : filterPlacesSingleSource(baseEligibleParking, filterCriteria)),
    [baseEligibleParking, bootLoading, filterCriteria],
  );

  // Endast i utvecklingsläge: exponera urval och kartposition så att testskript kan granska riktig data.
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    const debugWindow = window as unknown as { __parkiDebug?: Record<string, unknown> };
    const map = mapRef.current;
    debugWindow.__parkiDebug = {
      ...(debugWindow.__parkiDebug ?? {}),
      displayParking,
      filteredParking,
      ...(map ? { map: { lat: map.getCenter().lat, lng: map.getCenter().lng, zoom: map.getZoom() } } : {}),
    };
  }, [displayParking, filteredParking]);

  useEffect(() => {
    if (!import.meta.env.DEV || !mapReady) return;
    const map = mapRef.current;
    if (!map) return;
    const publish = () => {
      const debugWindow = window as unknown as { __parkiDebug?: Record<string, unknown> };
      const center = map.getCenter();
      debugWindow.__parkiDebug = { ...(debugWindow.__parkiDebug ?? {}), map: { lat: center.lat, lng: center.lng, zoom: map.getZoom() } };
    };
    publish();
    map.on("moveend", publish);
    return () => { map.off("moveend", publish); };
  }, [mapReady]);
  const feeCalculation = useMemo(() => {
    const start = new Date(calcStartInput);
    const end = new Date(calcEndInput);
    if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime())) {
      return { calculation: null as TariffFeeCalculation | null, error: "Välj både start- och sluttid." };
    }
    if (end.getTime() <= start.getTime()) {
      return { calculation: null as TariffFeeCalculation | null, error: "Sluttiden måste vara efter starttiden." };
    }
    return { calculation: calculateTariffFee(calcTariff, start, end), error: null as string | null };
  }, [calcEndInput, calcStartInput, calcTariff]);
  const parkedCarServiceWarning = useMemo(() => {
    if (!parkedCar) return null;
    return findServiceWarningNear(displayParking, parkedCar.lat, parkedCar.lng, new Date(clock), SERVICE_WARNING_HOURS);
  }, [clock, displayParking, parkedCar]);

  useEffect(() => {
    if (!parkedCar?.reminder || !parkedCarServiceWarning) return;
    const leadMs = reminderLeadOf(parkedCar) * 60 * 1000;
    const msLeft = parkedCarServiceWarning.occurrence.start.getTime() - clock;
    if (msLeft < 0 || msLeft > leadMs) return;
    if (serviceReminderFiredRef.current === parkedCarServiceWarning.occurrence.start.getTime()) return;
    serviceReminderFiredRef.current = parkedCarServiceWarning.occurrence.start.getTime();
    notifyParkedCar(
      `Servicetid ${formatServiceOccurrence(parkedCarServiceWarning.occurrence, new Date(clock))}: ${parkedCarServiceWarning.place.address}. Flytta bilen i tid.`,
      "parksthlm-service-warning",
    );
  }, [clock, notifyParkedCar, parkedCar, parkedCarServiceWarning]);
  const selectedParkingTariff = selectedParking && isTariffId(selectedParking.tariff) ? selectedParking.tariff : null;
  const selectedParkingCopy = selectedParking ? placeSheetDetail(selectedParking) : null;
  // Föreskrivna taxor utanför appens taxa 1–5 (taxa 11–14 m.m.) beskrivs med en hel
  // mening i källan. Beloppet får plats i faktarutan, men hela skrivningen behöver en
  // egen rad – annars blir "Pris" en textvägg i en smal kolumn.
  const selectedParkingOfficialRate = selectedParking && !selectedParking.free && !selectedParkingTariff
    && selectedParking.priceText.length > 40
    ? selectedParking.priceText
    : null;
  // P-skivepanelen visas när man öppnat den, eller när en nedräkning redan räknar ner
  // på just den här platsen.
  const discPanelPinned = selectedParking != null && discTimer != null && discTimer.placeId === selectedParking.id;
  const discPanelOpen = discEnabled && (discOpen || discPanelPinned);
  const discPresetMinutes = (() => {
    const max = selectedParking?.maxMinutes;
    if (max && max > 0) return [max, ...DISC_PRESETS.filter((preset) => preset < max)];
    return DISC_PRESETS;
  })();
  const selectedNavigation = selectedParking ? navigationLinks(selectedParking.lat, selectedParking.lng) : null;
  const selectedResidentPermit = selectedParking && !(selectedParking.kind === "street" && ((selectedParking.disabledSpaces ?? 0) > 0 || (selectedParking.mcSpaces ?? 0) > 0))
    ? residentPermitOf(selectedParking.priceText)
    : null;
  const selectedServiceOccurrence = selectedParking?.serviceText
    ? nextServiceOccurrence(selectedParking.serviceText, new Date(clock), 7 * 24)
    : null;
  const selectedEvOperator = selectedParking && hasEvCharging(selectedParking)
    ? evOperatorForName(`${selectedParking.name} ${selectedParking.operator ?? ""}`)
    : null;

  const loadParkingAround = useCallback(async (nextCategory: Category = category, requestedScope?: AreaScope) => {
    if (!online) {
      setAreaLoading(false);
      showNotice(nextCategory === "all"
        ? "Alla filter och sökningar rensade – sparad parkeringsdata för Stockholm visas"
        : "Internet krävs för att uppdatera. Sparad data visas.");
      return;
    }

    const seq = ++fetchSeqRef.current;
    if (typeof nextCategory !== "number") {
      setAreaLoading(true);
      try {
        if (nextCategory === "garage") {
          await fetchGlobalOsmParking("garage");
          void fetchApiParking();
        } else if (nextCategory === "free") {
          await Promise.all([fetchGlobalOsmParking("free"), fetchAllOfficialRuleParking(["ptillaten"])]);
        } else if (nextCategory === "disabled") {
          await fetchAllOfficialRuleParking(["prorelsehindrad"]);
        } else if (nextCategory === "mc") {
          await fetchAllOfficialRuleParking(["pmotorcykel"]);
        } else if (nextCategory === "ev") {
          await Promise.all([fetchEvCharging(), fetchOcmCharging(), fetchNobilCharging()]);
        } else if (nextCategory === "street" || nextCategory === "resident") {
          await fetchAllOfficialRuleParking(["ptillaten"]);
        } else {
          await Promise.all([
            fetchGlobalOsmParking("garage"),
            fetchGlobalOsmParking("free"),
            fetchAllOfficialRuleParking(["ptillaten", "prorelsehindrad", "pmotorcykel"]),
            fetchEvCharging(),
            fetchOcmCharging(),
            fetchNobilCharging(),
          ]);
          void fetchApiParking();
        }
        if (seq === fetchSeqRef.current) {
          setLastUpdatedAt(Date.now());
          setDataMode("live");
          showNotice(nextCategory === "all"
            ? "Alla filter och sökningar rensade – parkeringsdata för Stockholm uppdaterad"
            : `${categoryLabel(nextCategory)} uppdaterat för Stockholm`);
        }
      } catch {
        if (seq === fetchSeqRef.current) {
          setDataMode("saved");
          showNotice(`All data för ${categoryLabel(nextCategory).toLowerCase()} kunde inte hämtas just nu. Sparad data visas.`);
        }
      } finally {
        if (seq === fetchSeqRef.current) setAreaLoading(false);
      }
      return;
    }

    const scope = requestedScope ?? areaScope ?? {
      center: focusPosition,
      label: userPosition ? "din position" : "kartans område",
      radiusKm: AREA_SEARCH_RADIUS_KM,
    };
    setAreaScope(scope);
    setAreaLoading(true);

    try {
      await fetchNearbyOsmParking(scope);
      if (seq === fetchSeqRef.current) {
        setLastUpdatedAt(Date.now());
        showNotice(`Taxeregler uppdaterade för taxa ${nextCategory}`);
      }
    } catch {
      if (seq === fetchSeqRef.current) {
        showNotice("Kunde inte hämta all områdesdata just nu. Försök igen.");
      }
    } finally {
      if (seq === fetchSeqRef.current) setAreaLoading(false);
    }
  }, [areaScope, category, fetchAllOfficialRuleParking, fetchApiParking, fetchEvCharging, fetchGlobalOsmParking, fetchNearbyOsmParking, fetchNobilCharging, fetchOcmCharging, focusPosition, online, showNotice, userPosition]);

  const loadCurrentMapView = useCallback(async (): Promise<boolean> => {
    setSearchFocused(false);
    const map = mapRef.current;
    if (!map) {
      setAreaLoading(false);
      showNotice("Kartan är inte klar än. Försök igen om en stund.");
      return false;
    }
    const seq = ++fetchSeqRef.current;
    const prevAreaScope = areaScope;
    const prevLimitToArea = limitToArea;
    const prevRefCenter = mapReferenceCenter;
    const prevMapViewDirty = mapViewDirty;
    const center = toLatLng(map.getCenter());
    const mapBounds = map.getBounds();
    const bounds = {
      north: mapBounds.getNorth(),
      south: mapBounds.getSouth(),
      east: mapBounds.getEast(),
      west: mapBounds.getWest(),
    };
    const visibleRadiusKm = distanceKm(center, [bounds.north, bounds.east]);
    const clampedToMaxRadius = visibleRadiusKm > MAX_AREA_RADIUS_KM;
    const scope: AreaScope = {
      center,
      label: clampedToMaxRadius ? `kartans mitt (max ${MAX_AREA_RADIUS_KM} km)` : "aktuell kartvy",
      radiusKm: Math.min(MAX_AREA_RADIUS_KM, Math.max(AREA_SEARCH_RADIUS_KM, visibleRadiusKm)),
      // Listan filtreras mot kartans synliga gränser, inte en cirkel, så listan och kartan visar samma platser.
      bounds,
    };
    setMapReferenceCenter(center);
    setMapViewDirty(false);
    setAreaScope(scope);
    setLimitToArea(true);
    setAreaLoading(true);
    const officialRules: OfficialRule[] = category === "mc"
      ? ["pmotorcykel"]
      : category === "disabled"
        ? ["prorelsehindrad"]
        : category === "all" || category === "street" || category === "free" || category === "resident" || typeof category === "number"
          ? ["ptillaten"]
          : [];
    const tasks: Promise<unknown>[] = [fetchNearbyOsmParking(scope)];
    if (officialRules.length > 0) tasks.push(fetchOfficialRuleParking(officialRules, scope));
    if (category === "ev" || category === "all") tasks.push(Promise.allSettled([fetchEvCharging(), fetchOcmCharging(), fetchNobilCharging()]));
    try {
      const results = await Promise.allSettled(tasks);
      if (seq !== fetchSeqRef.current) return false;
      const anySucceeded = results.some((result) => result.status === "fulfilled");
      if (anySucceeded) {
        setLastUpdatedAt(Date.now());
        setDataMode("live");
        showNotice(clampedToMaxRadius
          ? `Kartvyn är bred – visar ${categoryLabel(category).toLowerCase()} inom ${Math.round(scope.radiusKm)} km från kartans mitt`
          : `Visar ${categoryLabel(category).toLowerCase()} i aktuell kartvy`);
      } else {
        // Behåll föregående urval när hämtningen misslyckas.
        setAreaScope(prevAreaScope);
        setLimitToArea(prevLimitToArea);
        setMapReferenceCenter(prevRefCenter);
        setMapViewDirty(prevMapViewDirty);
        setDataMode("saved");
        showNotice("All parkeringsdata i kartvyn kunde inte hämtas. Föregående resultat visas (sparad data).");
      }
      return anySucceeded;
    } catch {
      if (seq === fetchSeqRef.current) {
        setAreaScope(prevAreaScope);
        setLimitToArea(prevLimitToArea);
        setMapReferenceCenter(prevRefCenter);
        setMapViewDirty(prevMapViewDirty);
        setDataMode("saved");
        showNotice("All parkeringsdata i kartvyn kunde inte hämtas. Föregående resultat visas (sparad data).");
      }
      return false;
    } finally {
      if (seq === fetchSeqRef.current) setAreaLoading(false);
    }
  }, [areaScope, category, fetchEvCharging, fetchNearbyOsmParking, fetchNobilCharging, fetchOcmCharging, fetchOfficialRuleParking, limitToArea, mapReferenceCenter, mapViewDirty, showNotice]);

  // Live-knappen i sidhuvudet: uppdaterar data för samma filter och samma urval.
  // Den lägger aldrig till ett nytt kartvychip och kastar aldrig användarens resultat.
  const refreshLive = useCallback(async () => {
    if (!online) {
      setDataMode("saved");
      showNotice(lang === "en" ? "Offline – saved data is shown" : "Offline – sparade data visas");
      return;
    }
    const seq = ++fetchSeqRef.current;
    setAreaLoading(true);
    // Tidsstämpeln uppdateras direkt så Live-klockan aldrig stannar på en gammal tid.
    setLastUpdatedAt(Date.now());
    const tasks: Array<Promise<boolean | number | void>> = [];
    if (category === "ev") {
      tasks.push(fetchEvCharging(), fetchOcmCharging(), fetchNobilCharging());
    } else if (category === "garage") {
      tasks.push(fetchApiParking(true));
    } else if (category === "free") {
      tasks.push(fetchAllOfficialRuleParking(["ptillaten"]));
    } else if (category === "disabled") {
      tasks.push(fetchAllOfficialRuleParking(["prorelsehindrad"]));
    } else if (category === "mc") {
      tasks.push(fetchAllOfficialRuleParking(["pmotorcykel"]));
    } else if (typeof category === "number") {
      tasks.push(fetchAllOfficialRuleParking(["ptillaten"]));
    } else if (category === "street" || category === "resident") {
      tasks.push(fetchAllOfficialRuleParking(["ptillaten"]));
    } else {
      tasks.push(
        fetchApiParking(true),
        fetchAllOfficialRuleParking(["ptillaten", "prorelsehindrad", "pmotorcykel"]),
        fetchOcmCharging(),
        fetchNobilCharging(),
      );
    }
    try {
      const results = await Promise.allSettled(tasks);
      if (seq !== fetchSeqRef.current) return;
      const succeeded = results.filter((result) => result.status === "fulfilled" && result.value !== false).length;
      if (succeeded === 0) {
        setDataMode("saved");
        showNotice(lang === "en"
          ? `Live data could not be fetched. Saved results are shown (updated ${formatClock(new Date(lastUpdatedAt))}).`
          : `Live-data kunde inte hämtas. Sparade resultat visas (uppdaterade ${formatClock(new Date(lastUpdatedAt))}).`);
        return;
      }
      const now = new Date();
      setLastUpdatedAt(now.getTime());
      const partial = results.some((result) => result.status === "rejected" || result.value === false);
      setDataMode(partial ? "saved" : "live");
      // Notisen beskriver det faktiska urvalet (t.ex. en sökning), inte "alla platser".
      const selectionLabel = query.trim()
        ? `”${query.trim()}”`
        : selectedParking?.name
          ?? (lang === "en" ? categoryLabelEn(category).toLowerCase() : categoryLabel(category).toLowerCase());
      const liveToast = (timeLabel: string) => (lang === "en"
        ? `Updated: ${selectionLabel} · ${timeLabel} · ${partial ? "Saved data" : "Live"}`
        : `Uppdaterat: ${selectionLabel} · ${timeLabel} · ${partial ? "Sparad data" : "Live"}`);
      showNotice(liveToast(formatClock(now)));
      // Visa alltid den tid som faktiskt står på skärmen när listan målats klart.
      window.setTimeout(() => {
        if (seq !== fetchSeqRef.current) return;
        const painted = new Date();
        setLastUpdatedAt(painted.getTime());
        showNotice(liveToast(formatClock(painted)));
      }, 120);
    } catch {
      if (seq === fetchSeqRef.current) {
        setDataMode("saved");
        showNotice(lang === "en"
          ? `Live data could not be fetched. Saved results are shown (updated ${formatClock(new Date(lastUpdatedAt))}).`
          : `Live-data kunde inte hämtas. Sparade resultat visas (uppdaterade ${formatClock(new Date(lastUpdatedAt))}).`);
      }
    } finally {
      if (seq === fetchSeqRef.current) setAreaLoading(false);
    }
  }, [category, fetchApiParking, fetchAllOfficialRuleParking, fetchEvCharging, fetchNobilCharging, fetchOcmCharging, lang, lastUpdatedAt, online, query, selectedParking, showNotice]);

  // Skyddsnät: laddningsläget får aldrig fastna om ett nätanrop hänger sig.
  useEffect(() => {
    if (!areaLoading) return;
    const timer = window.setTimeout(() => setAreaLoading(false), 25_000);
    return () => window.clearTimeout(timer);
  }, [areaLoading]);


  useEffect(() => {
    if (category !== "mc") {
      lastMcFitCountRef.current = 0;
      return;
    }

    const map = mapRef.current;
    const motorcyclePlaces = filteredParking.filter((place) => (place.mcSpaces ?? 0) > 0);
    if (!map || motorcyclePlaces.length < 2 || motorcyclePlaces.length <= lastMcFitCountRef.current) return;

    lastMcFitCountRef.current = motorcyclePlaces.length;
    map.fitBounds(boundsOf(motorcyclePlaces.map((place) => [place.lat, place.lng] as LatLng)), {
      padding: 52,
      maxZoom: 11,
    });
  }, [category, filteredParking]);

  const searchMatches = useMemo(() => {
    const needle = normalize(query).replace(/\s+/g, " ");
    const places = needle
      ? filteredParking.filter((place) => matchesSearchQuery(place, needle))
      : filteredParking;
    return places
      .map((place) => ({ place, distance: distanceFromReferenceKm(distanceRef, [place.lat, place.lng] as LatLng) }))
      .sort((a, b) => a.distance - b.distance);
  }, [distanceRef, filteredParking, query]);

  // Finns sökordet utan aktiva filter? Då ska tomt läge skilja på "finns men filtret
  // ger noll träffar" och "sökordet finns inte alls".
  const queryWithoutFiltersExists = useMemo(() => {
    const value = query.trim();
    if (!value) return false;
    const needle = normalize(value).replace(/\s+/g, " ").trim();
    if (!needle || /^(?:parkering|parking|garage)\s+\d+$/.test(needle)) return false;
    // Behåll ett eventuellt områdesscope så att en gata utanför området inte
    // påstås finnas i området; rensa däremot alla kategori- och pris filter.
    const scopeOnly = filterPlacesSingleSource(baseEligibleParking, {
      category: "all",
      vehicleProfile: "car",
      cleaningSoonOnly: false,
      evConnector: "all",
      evMinPower: 0,
      evOperator: "all",
      evFreeOnly: false,
      freeOnly: false,
      residentDistrict: "all",
      includeRestricted: true,
      areaScope: areaScope ?? null,
      limitToArea: Boolean(areaScope && limitToArea),
      isCleaningSoon: () => false,
      isResidentPlace: isResidentPermitPlace,
    });
    return scopeOnly.some((place) => matchesSearchQuery(place, needle));
  }, [areaScope, baseEligibleParking, isResidentPermitPlace, limitToArea, query]);

  // Samma sak för ett område/gata som valts via adressförslaget (då är sökrutan tom).
  const areaHasUnfilteredPlaces = useMemo(() => {
    if (!areaScope) return false;
    const scopeOnly = filterPlacesSingleSource(baseEligibleParking, {
      category: "all",
      vehicleProfile,
      cleaningSoonOnly: false,
      evConnector: "all",
      evMinPower: 0,
      evOperator: "all",
      evFreeOnly: false,
      freeOnly: false,
      residentDistrict: "all",
      includeRestricted: true,
      areaScope,
      limitToArea: true,
      isCleaningSoon: () => false,
      isResidentPlace: isResidentPermitPlace,
    });
    return scopeOnly.length > 0;
  }, [areaScope, baseEligibleParking, isResidentPermitPlace, vehicleProfile]);

  const didYouMeanSuggestion = useMemo(() => {
    if (query.trim().length < 4 || searchMatches.length > 0 || searchLocations.length > 0 || queryWithoutFiltersExists) return null;
    return suggestDidYouMean(query);
  }, [query, queryWithoutFiltersExists, searchLocations.length, searchMatches.length]);

  // Visa ett områdes-/gatresultat som en lista i kartvyn i stället för att öppna en
  // slumpmässig närmaste plats. Avståndet mäts då från kartans mitt (inga påhittade adresser).
  const framePlacesInMap = (places: ParkingPlace[], maxZoom = 13.5) => {
    if (places.length === 0) return;
    const points = places.map((place) => [place.lat, place.lng] as LatLng);
    const minLat = Math.min(...points.map((p) => p[0]));
    const maxLat = Math.max(...points.map((p) => p[0]));
    const minLng = Math.min(...points.map((p) => p[1]));
    const maxLng = Math.max(...points.map((p) => p[1]));
    const center: LatLng = [(minLat + maxLat) / 2, (minLng + maxLng) / 2];
    setSearchPosition(null);
    setSearchLabel(undefined);
    setMapReferenceCenter(center);
    setLimitToArea(false);
    setAreaScope(null);
    setMapViewDirty(false);
    setSelectedParking(null);
    setSearchLocations([]);
    setSearchFocused(false);
    setPanelOpen(true);
    if (places.length === 1) {
      mapRef.current?.flyTo({ center: toLngLat([places[0].lat, places[0].lng]), zoom: 16, duration: 900 });
    } else {
      mapRef.current?.fitBounds(boundsOf(points), { padding: 70, maxZoom });
    }
  };

  const [visibleMapCount, setVisibleMapCount] = useState(-1);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    const bounds = map.getBounds();
    const south = bounds.getSouthWest().lat;
    const north = bounds.getNorthEast().lat;
    const west = bounds.getSouthWest().lng;
    const east = bounds.getNorthEast().lng;
    // Kartan använder EXAKT samma urval som listan (`searchMatches`) – alla träffar
    // klustras, även de som just nu ligger utanför vyn. Då beskriver listan, pins,
    // kluster och räknaren alltid samma urval.
    const freeSelection = resultSort === "free"
      ? searchMatches.filter(({ place }) => {
          const p = resolvePriceNow(place, new Date(clock));
          if (p.priceUncertain) return false;
          if (category === "ev") return Boolean(p.evPriceFree || p.evPriceIncluded);
          return p.status === "free_verified" || p.status === "free_unverified";
        })
      : searchMatches;
    const matchedPlaces = freeSelection.map((entry) => entry.place);
    const placesInView = matchedPlaces.filter(
      (place) => place.lat >= south && place.lat <= north && place.lng >= west && place.lng <= east,
    );
    // Uppdatera bara antalet synliga när kartan står still och inget laddas – annars
    // flimrar räknaren genom mellanvärden under zoomning och inpassning.
    if (!bootLoading && !areaLoading && mapSettled && !map.isMoving()) {
      setVisibleMapCount(placesInView.length);
    }

    const clusterItems = clusterPlacesForViewport(matchedPlaces, mapZoom, markerPriority);
    const clusterById = new Map(clusterItems.map((item) => [item.id, item]));
    placeByIdRef.current = new Map(matchedPlaces.map((place) => [place.id, place]));

    syncMarkers(parkingMarkersRef.current, map, (id) => {
      const item = clusterById.get(id);
      if (!item) return null;
      if (item.kind === "cluster") {
        const clusterLabel = lang === "en" ? `Cluster with ${item.count} parking places, click to zoom in` : `Kluster med ${item.count} parkeringsplatser, klicka för att zooma in`;
        const element = makeMarkerElement(
          "parking-cluster-wrap",
          `<div class="parking-cluster" role="button" aria-label="${clusterLabel}"><span>${item.count > 99 ? "99+" : item.count}</span></div>`,
        );
        element.title = lang === "en" ? `${item.count} places – zoom in` : `${item.count} platser – zooma in`; // DOM-översättning hoppar över kartmarkörer
        element.addEventListener("click", (event) => {
          event.stopPropagation();
          clearNotice();
          setSearchPosition(null);
          setSearchLabel(undefined);
          setMapReferenceCenter([item.lat, item.lng]);
          map.flyTo({ center: toLngLat([item.lat, item.lng]), zoom: item.expansionZoom, duration: 550 });
        });
        return { element, lngLat: toLngLat([item.lat, item.lng]), anchor: "center" };
      }

      const place = placeByIdRef.current.get(item.placeId);
      if (!place) return null;
      const { className, html } = parkingIcon(place, selectedParking?.id === place.id, category === "ev");
      const element = makeMarkerElement(className, html);
      element.title = place.name;
      element.setAttribute("role", "button");
      element.setAttribute("aria-label", lang === "en" ? tr(`${place.name}, ${place.address}`) : `${place.name}, ${place.address}`);
      element.addEventListener("click", (event) => {
        event.stopPropagation();
        const current = placeByIdRef.current.get(item.placeId);
        if (!current) return;
        setSelectedZone(null);
        setClickedPosition(null);
        setSearchFocused(false);
        setSelectedParking(current);
      });
      return { element, lngLat: toLngLat([place.lat, place.lng]), anchor: "bottom" };
    }, clusterItems.map((item) => item.id));

    // Uppdatera redan monterade markörer så ikonen (t.ex. E i elbilsläget) och
    // markerat läge alltid stämmer med aktuell kategori – syncMarkers återanvänder element.
    for (const [id, marker] of parkingMarkersRef.current) {
      if (!id.startsWith("p:")) continue;
      const placeId = id.slice(2);
      const place = placeByIdRef.current.get(placeId);
      if (!place) continue;
      const { html } = parkingIcon(place, selectedParking?.id === placeId, category === "ev");
      const element = marker.getElement();
      if (element.firstElementChild) element.innerHTML = html;
    }
  }, [areaLoading, bootLoading, category, clock, mapReady, mapSettled, mapZoom, mapViewDirty, resultSort, searchMatches, selectedParking, viewCenter, visibleMapCount]);

  // Om ett aktivt filter bara ger platser utanför den aktuella kartvyn ska kartan
  // visa samma träffar som listan i stället för noll markörer. En manuell panorering
  // rör inte filtret, så auto-inpassningen sker bara när själva filtervalet ändras.
  const autoFitFilterKey = `${category}|${freeOnly ? "freecombo" : ""}|${resultSort === "free" ? "free" : ""}|${serviceTonightOnly}|${residentDistrict}|${evMinPower}|${evConnector}|${evOperator}|${evFreeOnly}|${includeRestricted}|${vehicleProfile}`;
  const autoFitDoneRef = useRef("");
  useEffect(() => {
    if (!mapReady || bootLoading) return;
    // Sökningar (adress, stadsdel, gata), "Hämta kartvy" och detaljzoom styr kartan själva.
    if (query.trim()) return;
    if (limitToArea) return;
    if (category === "all" && !freeOnly && resultSort !== "free" && !serviceTonightOnly && residentDistrict === "all" && evMinPower === 0 && evConnector === "all" && evOperator === "all" && !evFreeOnly && !includeRestricted && vehicleProfile === "car") return;
    if (autoFitDoneRef.current === autoFitFilterKey) return;
    if (areaLoading || searchMatches.length === 0) return;
    const timer = window.setTimeout(() => {
      // Inpassningen sker även när några träffar redan syns i vyn – annars kan filtret ge
      // ett par markörer på en gammal detaljzoom medan listan visar tusentals platser.
      const points = searchMatches.map((entry) => [entry.place.lat, entry.place.lng] as LatLng);
      if (points.length === 0) return;
      autoFitDoneRef.current = autoFitFilterKey;
      const map = mapRef.current;
      if (!map) return;
      if (points.length === 1) {
        map.flyTo({ center: toLngLat(points[0]), zoom: 15, duration: 650 });
      } else {
        map.fitBounds(boundsOf(points), { padding: 70, maxZoom: 12.5, duration: 650 });
      }
    }, 450);
    return () => window.clearTimeout(timer);
  }, [autoFitFilterKey, searchMatches, areaLoading, mapReady, category, freeOnly, resultSort, serviceTonightOnly, query, limitToArea, residentDistrict, evMinPower, evConnector, evOperator, evFreeOnly, includeRestricted, vehicleProfile, bootLoading]);

  const resetCalculatorInputs = () => {
    const now = new Date();
    setCalcStartInput(toLocalDateTimeInput(now));
    setCalcEndInput(toLocalDateTimeInput(new Date(now.getTime() + 3 * 60 * 60 * 1000)));
  };

  const selectCategory = (next: Category, fit = false, fromSearchIntent = false) => {
    clearNotice();
    if (next === "all") {
      // "Alla" avbryter en pågående områdeshämtning så att ingen gammal områdesnotis
      // dyker upp efter återställningen.
      fetchSeqRef.current += 1;
      setAreaLoading(false);
    }
    // Gratis och Elbil ska kunna kombineras, oavsett ordning. Kombinationen lagras
    // som kategori Elbil + freeOnly, så elbilsfiltren (kW, kontakt, gratis laddning)
    // fortsätter fungera. Att trycka Gratis igen tar bort bara Gratis-delen, och att
    // trycka Elbil igen går tillbaka till bara Gratis. Område och sökord behålls.
    if (!fromSearchIntent && next === "free" && category === "ev") {
      setFreeOnly((active) => !active);
      setSelectedParking(null);
      setPanelOpen(true);
      setFiltersOpen(false);
      return;
    }
    if (!fromSearchIntent && next === "ev" && category === "free") {
      setCategory("ev");
      setFreeOnly(true);
      setResultSort("distance");
      setSelectedParking(null);
      setPanelOpen(true);
      setFiltersOpen(false);
      return;
    }
    if (!fromSearchIntent && next === "ev" && category === "ev" && freeOnly) {
      setCategory("free");
      setFreeOnly(false);
      setEvMinPower(0);
      setEvConnector("all");
      setEvOperator("all");
      setEvFreeOnly(false);
      setResultSort("distance");
      setSelectedParking(null);
      setPanelOpen(true);
      setFiltersOpen(false);
      return;
    }
    // En gammal delad länk i adressfältet får inte återuppstå vid nästa omladdning.
    try { if (window.location.search) window.history.replaceState(null, "", window.location.pathname); } catch { /* historik saknas */ }
    setCategory(next);
    if (isTariffId(next)) setCalcTariff(next);
    // Alla kategoribyten börjar från rena filter (inga kvarhängande elbils- eller taxefilter).
    const EV_FILTERS_RESET = next !== "ev";
    setServiceTonightOnly(false);
    setResidentDistrict("all");
    if (EV_FILTERS_RESET) {
      setEvMinPower(0);
      setEvConnector("all");
      setEvOperator("all");
      setEvFreeOnly(false);
    }
    setIncludeRestricted(false);
    setResultSort(typeof next === "number" ? "price" : "distance");
    setSelectedParking(null);
    setSelectedZone(null);
    setClickedPosition(null);
    setSearchLocations([]);
    setSearchFocused(false);
    setPanelOpen(true);
    setFiltersOpen(false);
    setFreeOnly(false);
    // Kategori + aktivt område kombineras: Garage efter en områdessökning ska bara
    // lista garage i området (och tvärtom). Bara Alla rensar området.
    if (next === "all") {
      setLimitToArea(false);
      setAreaScope(null);
      setMapViewDirty(false);
      // "Alla" är en sann återställning: sökord, alla filter, fordonsprofil, öppna paneler,
      // kalkylator, vald plats, notis och kartzoom nollställs.
      setQuery("");
      setSearchPosition(null);
      setSearchLabel(undefined);
      setMapReferenceCenter(STOCKHOLM_CENTER);
      userDraggedMapRef.current = false;
      setVehicleProfile("car");
      setVehicleProfileDraft("car");
      try { window.localStorage.setItem(VEHICLE_PROFILE_STORAGE_KEY, "car"); } catch { /* lagring saknas */ }
      setCalcTariff(3);
      resetCalculatorInputs();
      setSelectedZone(null);
      setRouteInfo(null);
      setInfoOpen(false);
      setVehicleProfileOpen(false);
      setFavoritesOpen(false);
      setParkedCarOpen(false);
      setPwaInstallOpen(false);
      setOfflineDialogOpen(false);
      setLegendOpen(false);
      mapRef.current?.flyTo({ center: toLngLat(STOCKHOLM_CENTER), zoom: 13, duration: 800 });
      showNotice(isEnglish
        ? "All filters and searches cleared – the list shows all parking in Stockholm, the map shows the current view"
        : "Alla filter och sökningar rensade – listan visar alla parkeringar i Stockholm, kartan visar aktuell vy");
    } else if (typeof next === "number") {
      showNotice(limitToArea || searchPosition || query.trim()
        ? (isEnglish ? `Tariff ${next} · street parking with tariff ${next} in the current selection` : `Taxa ${next} · gatuparkering med taxa ${next} i aktuellt urval`)
        : (isEnglish ? `Tariff ${next} · showing street parking with tariff ${next} in Stockholm` : `Taxa ${next} · visar gatuparkering med taxa ${next} i Stockholm`));
      if (fit && !limitToArea && !searchPosition && mapRef.current) {
        const points = TAX_AREAS.filter((area) => area.tariff === next).flatMap((area) => area.positions);
        if (points.length) mapRef.current.fitBounds(boundsOf(points), { padding: 70, maxZoom: 13 });
      }
    }
    // Sökordet behålls när man byter kategori så att filter och sökning kombineras.
    // Endast Alla (och en ny adress-/områdessökning) nollställer sökordet.
  };

  // Adress- och områdesökning via Nominatim. Används när man skickar sökningen och,
  // efter en kort paus, även när den lokala filtreringen inte hittar något. Utan det
  // andra steget ger ett områdesnamn som "Slussen" bara "Ingen parkering matchar".
  const geocodeSearchLocations = useCallback(async (rawValue: string, quiet = false): Promise<SearchLocation[]> => {
    const value = rawValue.trim();
    if (!value) return [];
    // OSM kallar nöjesparken för Gröna Lund. Användarens vanliga namn fungerar också.
    const geocodeValue = /^gr[oö]na lunds? tivoli$/i.test(value) ? "Gröna Lund" : value;
    const requestId = ++geocodeRequestRef.current;
    setSearching(true);
    try {
      const elapsed = Date.now() - lastGeocodeRef.current;
      if (elapsed < 1100) await new Promise((resolve) => window.setTimeout(resolve, 1100 - elapsed));
      lastGeocodeRef.current = Date.now();
      const params = new URLSearchParams({
        q: `${geocodeValue}, Stockholm`,
        format: "jsonv2",
        limit: "5",
        countrycodes: "se",
        addressdetails: "1",
        "accept-language": lang,
        bounded: "1",
        viewbox: "17.75,59.48,18.35,59.15",
      });
      const response = await fetch(`https://nominatim.openstreetmap.org/search?${params.toString()}`, {
        headers: { Accept: "application/json" },
      });
      if (!response.ok) throw new Error("Sökningen misslyckades");
      const result = (await response.json()) as Array<{
        display_name: string;
        lat: string;
        lon: string;
        type: string;
        address?: {
          postcode?: string;
          city?: string;
          town?: string;
          village?: string;
          municipality?: string;
          city_district?: string;
          suburb?: string;
        };
      }>;
      if (requestId !== geocodeRequestRef.current) return [];
      const hasHouseNum = /^\s*.+\s+\d+\s*$/.test(value);
      // Ingångar, biljettautomater och hållplatser är inga parkeringsområden. Utan detta
      // blev "Arlanda" en sökning runt Arlanda Express spår 4 mitt i city.
      const excludedTypes = new Set(["train_station_entrance", "ticket", "platform", "halt", "bus_stop", "tram_stop", "subway_entrance", "ferry_terminal"]);
      const pathTypes = new Set(["cycleway", "footway", "path", "steps", "pedestrian", "service", "track"]);
      const seen = new Set<string>();
      const seenVisible = new Set<string>();
      const seenCoords = new Set<string>();
      const ordered = result
        .filter((item) => !excludedTypes.has(item.type)
          && !/^arlanda express\b/i.test((item.display_name ?? "").trim())
          // Generiska kartnamn som "Parkering 2" ska inte gå att söka sig till som område.
          && !isTestOrJunkPlace((item.display_name ?? "").split(",")[0] ?? ""))
        // Riktiga vägar före cykel- och gångsträckor så att adressen hamnar mitt på vägen.
        .sort((a, b) => Number(pathTypes.has(a.type)) - Number(pathTypes.has(b.type)));
      const locations = ordered.flatMap((item) => {
        const raw = item.display_name.replace(/, Sverige$/, "");
        const parts = raw.split(",").map((s) => s.trim());
        const address = item.address;
        const locality = (/^164\s?\d\d/.test(address?.postcode ?? "") ? "Kista" : undefined)
          || address?.town || address?.village || address?.city
          || address?.city_district || address?.suburb || address?.municipality
          || parts.slice(1, 3).join(", ");
        const name = hasHouseNum ? value + ", " + locality : raw;
        const lat = Number(item.lat);
        const lng = Number(item.lon);
        const key = name.toLowerCase().replace(/\s+/g, " ");
        const stem = normalize(parts[0] || name.split(",")[0] || "").replace(/\s+/g, "").replace(/(et|en)$/, "").slice(0, 10);
        const shortKey = `${stem}|${Math.round(lat * 400)}|${Math.round(lng * 400)}`;
        // Samma synliga rad (gata + område) ska bara visas en gång, även om OSM har både
        // en cykelväg och en bilväg och postnummer eller kommun skiljer sig.
        const visibleKey = `${normalize(parts[0] ?? "")}|${normalize(parts.slice(1, 4).join(","))}`;
        if (seen.has(key) || seenVisible.has(visibleKey) || seenCoords.has(shortKey)) return [];
        seen.add(key);
        seenVisible.add(visibleKey);
        seenCoords.add(shortKey);
        return [{ name, lat, lng, type: item.type }];
      }).slice(0, 4);
      setSearchLocations(locations);
      if (locations.length === 0 && !quiet) {
        showNotice("Ingen adress hittades i Stockholm");
      }
      return locations;
    } catch {
      if (requestId === geocodeRequestRef.current && !quiet) showNotice("Adressökningen kunde inte nås just nu");
      return [];
    } finally {
      if (requestId === geocodeRequestRef.current) setSearching(false);
    }
  }, [lang, showNotice]);

  // Fråga alltid Nominatim efter adressförslag medan användaren skriver (även om lokala träffar finns,
  // t.ex. Drottninggatan 33), utom för rena filterord som Taxa 1 / Tariff 1.
  useEffect(() => {
    const value = query.trim();
    if (!searchFocused || !online || value.length < 3) return;
    if (detectSearchIntent(value).kind !== "none") return;
    const timer = window.setTimeout(() => { void geocodeSearchLocations(value, true); }, 450);
    return () => window.clearTimeout(timer);
  }, [geocodeSearchLocations, online, query, searchFocused]);

  // En ny adress-/områdessökning ska inte ärva ett gammalt taxefilter och ge noll träffar.
  // Filtren rensas och användaren får tydligt veta det i notisen.
  const clearFiltersForNewSearch = () => {
    const hadFilters = category !== "all" || serviceTonightOnly || evMinPower > 0 || evConnector !== "all"
      || evOperator !== "all" || evFreeOnly || residentDistrict !== "all" || includeRestricted || limitToArea;
    try { if (window.location.search) window.history.replaceState(null, "", window.location.pathname); } catch { /* historik saknas */ }
    setCategory("all");
    setServiceTonightOnly(false);
    setResidentDistrict("all");
    setEvMinPower(0);
    setEvConnector("all");
    setEvOperator("all");
    setEvFreeOnly(false);
    setFreeOnly(false);
    setIncludeRestricted(false);
    setResultSort("distance");
    setSelectedZone(null);
    setClickedPosition(null);
    setFiltersOpen(false);
    setSelectedParking(null);
    setLimitToArea(false);
    setAreaScope(null);
    setSearchPosition(null);
    setSearchLabel(undefined);
    return hadFilters;
  };

  const handleSearch = async (event: FormEvent) => {
    event.preventDefault();
    clearNotice();
    const value = query.trim();
    setPanelOpen(true);
    if (!value) {
      setSearchFocused(true);
      return;
    }
    // En ny sökning avbryter äldre adress- och områdeshämtningar. Då kan varken en gammal
    // områdesnotis eller en gammal lista (t.ex. från Arlanda) visas efter den nya sökningen.
    fetchSeqRef.current += 1;
    geocodeRequestRef.current += 1;
    setAreaLoading(false);
    setSearching(false);

    const intent = detectSearchIntent(value);
    if (intent.kind === "category") {
      // En ny sökning efter taxa/kategori börjar om från hela Stockholm och rensar
      // tidigare specialfilter (t.ex. Städtid snart) så att resultatet blir det väntade.
      clearFiltersForNewSearch();
      setSearchPosition(null);
      setSearchLabel(undefined);
      setAreaScope(null);
      setLimitToArea(false);
      selectCategory(intent.category, typeof intent.category === "number", true);
      setQuery("");
      return;
    }
    if (intent.kind === "cleaning") {
      setServiceTonightOnly(true);
      setLimitToArea(false);
      setAreaScope(null);
      setSearchPosition(null);
      setSearchLabel(undefined);
      setPanelOpen(true);
      setQuery("");
      showNotice("Visar gator med städtid inom 24 timmar – kontrollera skyltningen");
      return;
    }
    setSearchFocused(false);
    // En ny skickad sökning ersätter alltid det gamla området, även om den inte
    // hittar något. Kategorifilter (Garage, Gratis, Elbil m.fl.) behålls och
    // kombineras med den nya sökningen.
    setLimitToArea(false);
    setAreaScope(null);
    setSearchPosition(null);
    setSearchLabel(undefined);

    // Kända stadsdelar ska ge en lista över området – aldrig öppna en slumpmässig plats.
    const district = STOCKHOLM_DISTRICTS.find((name) => normalize(name) === normalize(value));
    if (district) {
      setSearchFocused(false);
      setQuery(district);
      setSearchLocations([]);
      // Aktiv kategori och aktiva filter behålls: Garage + Vasastaden ska bara
      // lista garage i Vasastaden, precis som Vasastaden + Garage.
      const targetFilters = {
        ...filterCriteria,
        areaScope: null,
        limitToArea: false,
      };
      const matches = filterPlacesSingleSource(baseEligibleParking, targetFilters)
        .filter((place) => searchablePlaceText(place).includes(normalize(district)));
      if (matches.length > 0) {
        framePlacesInMap(matches, 13);
        void fetchAllOfficialRuleParking(["ptillaten"]).catch(() => {});
        return;
      }
      // Inga textträffar med aktivt filter: fall vidare till adressökningen nedan,
      // som sätter ett nytt områdesscope runt stadsdelen med filtret kvar.
    }

    // Adresser med husnummer ska hitta adressen direkt (autocomplete eller Nominatim).
    const looksLikeAddress = /\d/.test(value);
    if (looksLikeAddress) {
      let loc = searchLocations[0];
      if (!loc && online) {
        const locations = await geocodeSearchLocations(value, true);
        loc = locations[0];
      }
      if (loc) {
        await chooseSearchLocation(loc);
        return;
      }
      if (!online) {
        showNotice("Adressökning kräver internet. Sparade parkeringar går att söka offline.");
        return;
      }
      showNotice("Ingen adress eller parkering hittades i Stockholm");
      return;
    }

    // Sökningen kombineras med aktiv kategori och aktiva filter – inget filter rensas.
    // Det gamla områdesscopet räknas inte med, det ersätts av den nya sökningen.
    const freshMatches = filterPlacesSingleSource(baseEligibleParking, { ...filterCriteria, areaScope: null, limitToArea: false })
      .filter((place) => matchesSearchQuery(place, value))
      .map((place) => ({ place, distance: distanceFromReferenceKm(distanceRef, [place.lat, place.lng] as LatLng) }))
      .sort((a, b) => a.distance - b.distance);
    if (freshMatches.length > 0) {
      const single = freshMatches.length === 1 ? freshMatches[0].place : null;
      if (single) {
        setSearchPosition(null);
        setSearchLabel(undefined);
        setMapViewDirty(false);
        mapRef.current?.flyTo({ center: toLngLat([single.lat, single.lng]), zoom: 16, duration: 900 });
        setSelectedParking(single);
      } else {
        framePlacesInMap(freshMatches.map((entry) => entry.place));
      }
      return;
    }

    const suggestion = suggestDidYouMean(value);
    if (suggestion) {
      showNotice(`Menade du ${suggestion}?`);
      return;
    }

    if (!online) {
      showNotice("Adressökning kräver internet. Sparade parkeringar går att söka offline.");
      return;
    }

    const locations = await geocodeSearchLocations(value, true);
    if (locations.length === 1) {
      await chooseSearchLocation(locations[0]);
      return;
    }
    if (locations.length > 1) {
      setSearchLocations(locations);
      setSearchFocused(true);
      return;
    }
    showNotice("Ingen adress eller parkering hittades i Stockholm");
  };

  const chooseSearchLocation = async (location: SearchLocation) => {
    const position: LatLng = [location.lat, location.lng];
    const cleanLabel = location.name.split(",")[0];
    const scope: AreaScope = { center: position, label: cleanLabel, radiusKm: AREA_SEARCH_RADIUS_KM };
    setSearchPosition(position);
    setSearchLabel(cleanLabel);
    setMapReferenceCenter(position);
    setMapViewDirty(false);
    setAreaScope(scope);
    setLimitToArea(true);
    setClickedPosition(null);
    setSelectedParking(null);
    setSearchFocused(false);
    setQuery("");
    setSearchLocations([]);
    setResultSort("distance");
    setPanelOpen(true);
    mapRef.current?.flyTo({ center: toLngLat(position), zoom: 14.5, duration: 1200 });
    // Områdets platser finns redan i den inlästa datan, så listan visas direkt. Färsk
    // OSM-data och API-data hämtas i bakgrunden; om användaren gör en ny sökning medan
    // hämtningen pågår får den gamla hämtningen varken visa sin notis eller ändra läget.
    const loadSeq = ++fetchSeqRef.current;
    const radiusText = `${AREA_SEARCH_RADIUS_KM.toString().replace(".", lang === "en" ? "." : ",")} km`;
    try {
      // En källa (t.ex. Overpass) kan vara nere utan att de andra misslyckas. Visa då
      // det som hämtats och behåll gamla data bara om ingen källa svarade.
      const fetched = await Promise.allSettled([
        fetchNearbyOsmParking(scope),
        fetchOfficialRuleParking(["ptillaten", "prorelsehindrad", "pmotorcykel"], scope),
        fetchApiParking(),
      ]);
      if (loadSeq !== fetchSeqRef.current) return;
      const anySucceeded = fetched.some((result) => result.status === "fulfilled" && result.value !== false);
      if (anySucceeded) {
        setLastUpdatedAt(Date.now());
        setDataMode("live");
        showNotice(lang === "en"
          ? `Parking within ${radiusText} of ${scope.label} loaded`
          : `Parkering inom ${radiusText} från ${scope.label} har hämtats`);
      } else {
        setDataMode("saved");
        showNotice(lang === "en"
          ? `Not all parking within ${radiusText} could be fetched. Saved data is shown.`
          : `Alla parkeringar inom ${radiusText} kunde inte hämtas. Sparad data visas.`);
      }
    } catch {
      if (loadSeq !== fetchSeqRef.current) return;
      setDataMode("saved");
      showNotice(lang === "en"
        ? `Not all parking within ${radiusText} could be fetched. Saved data is shown.`
        : `Alla parkeringar inom ${radiusText} kunde inte hämtas. Sparad data visas.`);
    }
  };

  const updateUserLocation = useCallback((next: LatLng, accuracy: number, followRoute = false, gpsHeading?: number | null) => {
    setUserPosition(next);
    setSearchPosition(null);
    // Riktning: GPS-heading i första hand, annars bäring från förra punkten när bilen
    // rört sig, annars bäring mot nästa ruttpunkt. Behåll senaste riktningen vid stillastående.
    if (followRoute) {
      let heading = headingRef.current;
      const movedFromLast = lastPosRef.current ? distanceKm(lastPosRef.current, next) * 1000 : Number.POSITIVE_INFINITY;
      if (gpsHeading != null && Number.isFinite(gpsHeading) && (movedFromLast > 5 || lastPosRef.current == null)) {
        heading = ((gpsHeading % 360) + 360) % 360;
      } else if (lastPosRef.current) {
        const movedMeters = distanceKm(lastPosRef.current, next) * 1000;
        if (movedMeters > 6) heading = bearingBetween(lastPosRef.current, next);
        else {
          const activeRoute = routeInfoRef.current;
          if (activeRoute?.positions?.length) {
            const { nearestMeters } = routeProgress(next, activeRoute.positions);
            if (nearestMeters < 200) {
              let nearestIndex = 0;
              let best = Number.POSITIVE_INFINITY;
              activeRoute.positions.forEach((routePosition, index) => {
                const meters = distanceKm(next, routePosition) * 1000;
                if (meters < best) {
                  best = meters;
                  nearestIndex = index;
                }
              });
              const ahead = activeRoute.positions[Math.min(nearestIndex + 2, activeRoute.positions.length - 1)];
              if (ahead && distanceKm(next, ahead) * 1000 > 8) heading = bearingBetween(next, ahead);
            }
          }
        }
      }
      headingRef.current = heading;
    }
    lastPosRef.current = next;
    const map = mapRef.current;
    if (map && mapReadyRef.current) {
      const accuracySource = map.getSource("accuracy") as unknown as { setData: (data: GeoFeatureCollection) => void } | undefined;
      accuracySource?.setData({
        type: "FeatureCollection",
        features: [{
          type: "Feature",
          properties: {},
          geometry: { type: "Polygon", coordinates: circlePolygon(next, Math.min(accuracy, 220)) },
        }],
      });
      // I körläge: modern bil med nos i färdriktningen. Annars: vanlig blå prick.
      const { className, html } = followRoute ? drivingCarIcon(headingRef.current) : userIcon();
      const element = makeMarkerElement(className, html);
      element.title = followRoute ? "Din bil – körläge" : "Din position";
      userMarkerRef.current?.remove();
      userMarkerRef.current = new MapLibreMarker({ element }).setLngLat(toLngLat(next)).addTo(map);
    }
    // Följ bilen men rör aldrig zoomen här – höjden bestämmer du själv med +/– och den
    // ligger kvar tills du ändrar den igen. I 3D-läge lutas kartan och vrids efter
    // färdriktningen som i Google Maps/Waze; i 2D-läge hålls den platt och norr-upp.
    if (followRoute && map) {
      if (map3dRef.current) {
        map.easeTo({ center: toLngLat(next), bearing: headingRef.current, pitch: DRIVING_PITCH, duration: 500 });
      } else {
        map.easeTo({ center: toLngLat(next), bearing: 0, pitch: 0, duration: 500 });
      }
    }
  }, []);

  // Schemalägg framtida bakgrundsnotis i native-appen så påminnelsen ringer även när appen är stängd.
  useEffect(() => {
    if (!parkedCar?.reminder || !parkedCarTariff) {
      void cancelScheduledNotification("parksthlm-parked-car");
      return;
    }
    const lead = reminderLeadOf(parkedCar);
    const boundary = nextFreeBoundary(parkedCarTariff, new Date());
    if (!boundary) {
      void cancelScheduledNotification("parksthlm-parked-car");
      return;
    }
    const triggerAt = boundary.at.getTime() - lead * 60_000;
    const message = boundary.amount === 0
      ? `Gratis parkering från ${formatClock(boundary.at)}.`
      : `Avgiften börjar ${formatClock(boundary.at)} med ${boundary.amount} kr/tim – flytta bilen eller betala.`;
    void scheduleNotificationAt("Din parkerade bil", message, "parksthlm-parked-car", triggerAt);
  }, [parkedCar, parkedCarTariff]);

  // Schemalägg framtida bakgrundsnotis för P-skivan (10 min varning + när tiden går ut).
  useEffect(() => {
    if (!discTimer) {
      void cancelScheduledNotification("parksthlm-disc-warn");
      void cancelScheduledNotification("parksthlm-disc");
      return;
    }
    const warnAt = discTimer.endsAt - DISC_WARN_MINUTES * 60_000;
    void scheduleNotificationAt(
      "Din parkerade bil",
      `${DISC_WARN_MINUTES} min kvar på P-skivan (${discTimer.placeName}).`,
      "parksthlm-disc-warn",
      warnAt,
    );
    void scheduleNotificationAt(
      "Din parkerade bil",
      `P-skivan har gått ut (${discTimer.placeName}). Flytta bilen.`,
      "parksthlm-disc",
      discTimer.endsAt,
    );
  }, [discTimer]);

  const locateUser = () => {
    setLocating(true);
    void getCurrentLocation().then(
      (position) => {
        const next: LatLng = [position.lat, position.lng];
        updateUserLocation(next, position.accuracy);
        setClickedPosition(null);
        setLocating(false);
        mapRef.current?.flyTo({ center: toLngLat(next), zoom: 16, duration: 1200 });
        void fetchOfficialRuleParking(
          ["ptillaten", "prorelsehindrad", "pmotorcykel"],
          { center: next, label: "din position", radiusKm: AREA_SEARCH_RADIUS_KM },
        );
        showNotice("GPS-position hittad", {
          label: "Parkera här",
          run: () => quickParkAtPosition(next),
        });
      },
      (error: unknown) => {
        setLocating(false);
        showNotice(locationErrorMessage(error));
      },
    );
  };

  const calculateRoute = useCallback(async (destination: ParkingPlace, start: LatLng, tracking: boolean) => {
    setRouteLoading(true);
    const map = mapRef.current;
    const routeSource = map?.getSource("route") as unknown as { setData: (data: GeoFeatureCollection) => void } | undefined;
    routeSource?.setData(emptyFeatureCollection());
    const drawRoute = (positions: LatLng[], fallback: boolean, distance: number, minutes: number, steps: NavigationStep[] = []) => {
      routeSource?.setData({
        type: "FeatureCollection",
        features: [{
          type: "Feature",
          properties: {},
          geometry: { type: "LineString", coordinates: positions.map(toLngLat) },
        }],
      });
      // Streckad linje när bara fågelvägen kan visas (offline).
      // Heldragen linje normalt ([1, 0] = streck utan mellanrum), streckad för fågelvägen.
      map?.setPaintProperty("route-line", "line-dasharray", fallback ? [2, 2.2] : [1, 0]);
      const willTrack = tracking && !fallback;
      if (willTrack) {
        // Visa bilen direkt vid startpunkten; annars syns den först när GPS-spårningen ger en ny punkt.
        updateUserLocation(positions[0], 20, true);
        // Körläge: starta på din sparade höjd i stället för att zooma ut till hela rutten.
        // Omdirigeringar under körning rör inte zoomen alls.
        const isReroute = routeInfoRef.current?.tracking === true;
        if (!isReroute) {
          map?.flyTo({
            center: toLngLat(positions[0]),
            zoom: drivingZoomRef.current,
            bearing: map3dRef.current ? headingRef.current : 0,
            pitch: map3dRef.current ? DRIVING_PITCH : 0,
            duration: 1000,
          });
        }
      } else {
        map?.fitBounds(boundsOf(positions), { padding: { top: 90, bottom: 170, left: 420, right: 70 }, maxZoom: 17 });
      }
      setRouteInfo({ distance, minutes, fallback, destination, positions, steps, currentStep: 0, remainingMeters: distance * 1000, tracking: willTrack, arrived: false });
      setSelectedParking(null);
    };

    try {
      if (!online) throw new Error("offline");
      const url = `https://router.project-osrm.org/route/v1/driving/${start[1]},${start[0]};${destination.lng},${destination.lat}?overview=full&geometries=geojson&steps=true`;
      const response = await fetch(url);
      if (!response.ok) throw new Error("route");
      const data = (await response.json()) as {
        routes?: Array<{
          distance: number;
          duration: number;
          geometry: { coordinates: [number, number][] };
          legs?: Array<{ steps?: Array<{ distance: number; name?: string; maneuver?: { type?: string; modifier?: string; exit?: number; location?: [number, number] } }> }>;
        }>;
      };
      const route = data.routes?.[0];
      if (!route) throw new Error("route");
      const positions = route.geometry.coordinates.map(([lng, lat]) => [lat, lng] as LatLng);
      const steps = (route.legs ?? []).flatMap((leg) => leg.steps ?? []).flatMap((step): NavigationStep[] => {
        const location = step.maneuver?.location;
        if (!location || !Number.isFinite(location[0]) || !Number.isFinite(location[1])) return [];
        return [{
          instruction: navigationInstruction(step.maneuver?.type, step.maneuver?.modifier, step.name, step.maneuver?.exit),
          distance: step.distance,
          location: [location[1], location[0]],
        }];
      });
      drawRoute(positions, false, route.distance / 1000, route.duration / 60, steps);
    } catch {
      const direct = distanceKm(start, [destination.lat, destination.lng]);
      drawRoute([start, [destination.lat, destination.lng]], true, direct, (direct / 25) * 60);
      showNotice("Visar fågelvägen. Vägrutt kräver internet.");
    } finally {
      setRouteLoading(false);
    }
  }, [online, showNotice, updateUserLocation]);

  const clearRoute = () => {
    const map = mapRef.current;
    const wasTracking = routeInfoRef.current?.tracking === true;
    (map?.getSource("route") as unknown as { setData: (data: GeoFeatureCollection) => void } | undefined)?.setData(emptyFeatureCollection());
    // Räta upp kartan igen efter körläget – men bara om vi faktiskt körde, så att en
    // manuellt lutad/vriden karta i normalläge lämnas orörd.
    if (wasTracking) map?.easeTo({ pitch: 0, bearing: 0, duration: 500 });
    setRouteInfo(null);
  };

  // All vägvisning sköts av Google Maps/Waze: knappen öppnar bara valet.
  const buildRoute = (destination: ParkingPlace) => setNavTarget(destination);

  useEffect(() => {
    if (!routeInfo?.tracking || routeInfo.arrived) return;
    const stopWatching = watchLocation(
      (position) => {
        const next: LatLng = [position.lat, position.lng];
        updateUserLocation(next, position.accuracy, true, position.heading);
        const activeRoute = routeInfoRef.current;
        if (!activeRoute?.tracking) return;

        const { nearestMeters, remainingMeters } = routeProgress(next, activeRoute.positions);
        const arrived = distanceKm(next, [activeRoute.destination.lat, activeRoute.destination.lng]) * 1000 < 35;
        let currentStep = activeRoute.currentStep;
        while (currentStep < activeRoute.steps.length - 1 && distanceKm(next, activeRoute.steps[currentStep].location) * 1000 < 35) currentStep += 1;
        setRouteInfo({ ...activeRoute, currentStep, remainingMeters, tracking: !arrived, arrived });

        if (arrived) {
          showNotice("Du är framme vid parkeringen");
          return;
        }
        if (!activeRoute.fallback && nearestMeters > 90 && Date.now() - lastRerouteRef.current > 15_000) {
          lastRerouteRef.current = Date.now();
          showNotice("Du har lämnat rutten — räknar om");
          void calculateRoute(activeRoute.destination, next, true);
        }
      },
      () => showNotice("GPS-spårning avbröts. Kontrollera platsbehörigheten."),
    );
    return stopWatching;
  }, [calculateRoute, routeInfo?.arrived, routeInfo?.tracking, showNotice, updateUserLocation]);

  const dismissPwaInstall = () => {
    sessionStorage.setItem(PWA_INSTALL_DISMISSAL_KEY, "true");
    setPwaInstallOpen(false);
  };

  const handlePwaInstall = async () => {
    if (installPlatform === "ios") {
      setPwaInstallOpen(false);
      return;
    }

    if (manualInstallHelp) {
      setPwaInstallOpen(false);
      return;
    }

    const prompt = deferredPromptRef.current ?? ((window as any).__ipp as BeforeInstallPromptEvent | null);
    if (!prompt) {
      setManualInstallHelp(true);
      return;
    }

    try {
      await prompt.prompt();
      const { outcome } = await prompt.userChoice;
      deferredPromptRef.current = null;
      (window as any).__ipp = null;
      setCanInstall(false);
      setPwaInstallOpen(false);

      if (outcome === "accepted") {
        showNotice("Appen installerad!");
      } else {
        sessionStorage.setItem(PWA_INSTALL_DISMISSAL_KEY, "true");
      }
    } catch {
      deferredPromptRef.current = null;
      (window as any).__ipp = null;
      setManualInstallHelp(true);
    }
  };

  const saveOffline = () => {
    trackEvent("Spara offline");
    const map = mapRef.current;
    setOfflineTiles(map ? collectOfflineTileUrls({
      north: map.getBounds().getNorth(),
      south: map.getBounds().getSouth(),
      east: map.getBounds().getEast(),
      west: map.getBounds().getWest(),
    }) : []);
    setOfflineDialogOpen(true);
  };

  const triggerHomeScreenInstall = async () => {
    if (!isStandalone && isIosDevice()) {
      setInstallPlatform("ios");
      setPwaInstallOpen(true);
      return;
    }
    if (deferredPromptRef.current) {
      try {
        await deferredPromptRef.current.prompt();
        const { outcome } = await deferredPromptRef.current.userChoice;
        if (outcome === "accepted") showNotice("Appen lades till på hemskärmen!");
      } catch {
        setInstallPlatform("android");
        setManualInstallHelp(true);
        setPwaInstallOpen(true);
      }
      deferredPromptRef.current = null;
      setCanInstall(false);
    } else {
      setInstallPlatform(isIosDevice() ? "ios" : "android");
      setManualInstallHelp(true);
      setPwaInstallOpen(true);
    }
  };

  const startOfflineDownload = async () => {
    if (offlineProgress || offlineDownloadRef.current) return;  // Already downloading
    setOfflineDialogOpen(false);
    const urls = offlineTiles;
    if (!urls.length) { showNotice("Kunde inte beräkna kartrutor."); return; }
    if (urls.length > MAX_OFFLINE_TILES) {
      showNotice(`Området är för stort för offline-nedladdning. Zooma in och försök igen (max ${MAX_OFFLINE_TILES} rutor).`);
      return;
    }
    offlineDownloadRef.current = true;
    setOfflineProgress({ cached: 0, total: urls.length });
    const finishOffline = () => {
      localStorage.setItem("parksthlm-offline-ready", "true");
      setOfflineReady(true);
      setOfflineProgress(null);
      offlineDownloadRef.current = false;
      showNotice(`Offline klart – ${urls.length} kartrutor och parkeringsdata är sparade på enheten.`);
    };

    // Den inbyggda appen körs på capacitor:// och har ingen service worker. Där sparas
    // kartrutorna i telefonens IndexedDB i stället och läses tillbaka via
    // transformRequest (se src/tile-cache.ts) – offline-läget fungerar likadant.
    if (isNativeApp()) {
      try {
        await downloadTiles(urls, (cached, total) => setOfflineProgress({ cached, total }));
        finishOffline();
      } catch {
        setOfflineProgress(null);
        showNotice("Kunde inte starta nedladdningen.");
      } finally {
        offlineDownloadRef.current = false;
      }
      return;
    }

    let handler: ((e: MessageEvent) => void) | undefined;
    try {
      const registration = await navigator.serviceWorker!.ready;
      handler = (e: MessageEvent) => {
        if (e.data?.type === "OFFLINE_PROGRESS") {
          setOfflineProgress({ cached: e.data.cached, total: e.data.total });
          if (e.data.cached >= e.data.total) {
            if (handler) navigator.serviceWorker.removeEventListener("message", handler);
            finishOffline();
          }
        }
      };
      navigator.serviceWorker.addEventListener("message", handler);
      registration.active?.postMessage({ type: "PREPARE_OFFLINE", urls });
    } catch {
      // Lyssnaren ska bort även när starten misslyckas, annars ligger den kvar.
      if (handler) navigator.serviceWorker.removeEventListener("message", handler);
      offlineDownloadRef.current = false;
      setOfflineProgress(null);
      showNotice("Kunde inte starta nedladdningen.");
    }
  };

  const showParking = (place: ParkingPlace) => {
    setSelectedZone(null);
    setSelectedParking(place);
    mapRef.current?.flyTo({ center: toLngLat([place.lat, place.lng]), zoom: Math.max(mapRef.current?.getZoom() ?? 15, 15), duration: 800 });
  };

  const isFavorite = (place: ParkingPlace) => favorites.some((favorite) => favorite.id === place.id);

  const toggleFavorite = (place: ParkingPlace) => {
    if (isFavorite(place)) {
      setFavorites((current) => current.filter((favorite) => favorite.id !== place.id));
      showNotice("Parkeringen togs bort från favoriter");
      return;
    }
    setFavorites((current) => [...current, place]);
    trackEvent("Favorit sparad");
    showNotice("Parkeringen sparades som favorit");
  };

  const showFavorite = (place: ParkingPlace) => {
    setFavoritesOpen(false);
    setPanelOpen(false);
    showParking(place);
  };

  const shareUrlFor = (place?: ParkingPlace | null) => {
    const base = `${window.location.origin}${window.location.pathname}`;
    const queryText = query.trim();
    const english = lang === "en";
    let reference: { lat: number; lng: number; label?: string; radiusKm?: number } | null = null;
    if (!place) {
      if (searchPosition && searchLabel) {
        reference = { lat: searchPosition[0], lng: searchPosition[1], label: searchLabel, radiusKm: areaScope?.radiusKm };
      } else if (limitToArea && areaScope) {
        const raw = areaScope.label;
        const isLiveMapRaw = raw === "aktuell kartvy" || raw === "current map view";
        const label = isLiveMapRaw
          ? (english ? "Shared map view" : "Delad kartvy")
          : mapViewDirty ? `${raw} (${english ? "previous view" : "föregående vy"})` : raw;
        reference = { lat: areaScope.center[0], lng: areaScope.center[1], label, radiusKm: areaScope.radiusKm };
      }
    }
    return buildDeepLinkUrl(base, {
      spot: place ?? null,
      category,
      query: queryText || undefined,
      area: category === "resident" && residentDistrict !== "all" ? residentDistrict : undefined,
      residentDistrict: residentDistrict !== "all" ? residentDistrict : undefined,
      sort: resultSort,
      cleaning: serviceTonightOnly,
      evPower: evMinPower,
      evConnector: evConnector !== "all" ? evConnector : undefined,
      evOperator: evOperator !== "all" ? evOperator : undefined,
      evFree: evFreeOnly,
      includeRestricted,
      reference,
    });
  };

  const shareCurrentViewOrPlace = async (place?: ParkingPlace | null) => {
    const url = shareUrlFor(place);
    const isEnglish = lang === "en";
    const heading = place ? placeListCopy(place).heading : undefined;
    const title = buildShareTitle(isEnglish, heading, category, query);
    const price = place
      ? (() => { const p = resolvePriceNow(place, new Date(clock)); return isEnglish ? p.labelEn : p.labelSv; })()
      : categoryLabel(category);
    const description = place
      ? buildShareDescription(isEnglish, heading, placeListCopy(place).detail, price)
      : buildShareDescription(isEnglish);
    const text = place
      ? `${heading}\n${place.address}, ${place.area}\n${price}\n${url}`
      : `${title}\n${description}\n${url}`;
    trackEvent("Delade parkering");
    // Visa den delade länken i adressfältet direkt så att användaren ser vilken vy som delas.
    try { window.history.replaceState(null, "", url); } catch { /* historik-API kan saknas */ }
    // Kopiera alltid länken först så att "Länk kopierad" alltid kan visas.
    let copied = false;
    try {
      await navigator.clipboard.writeText(url);
      copied = true;
    } catch {
      try {
        const textarea = document.createElement("textarea");
        textarea.value = url;
        textarea.style.position = "fixed";
        textarea.style.opacity = "0";
        document.body.appendChild(textarea);
        textarea.select();
        copied = document.execCommand("copy");
        textarea.remove();
      } catch { copied = false; }
    }
    showNotice(copied ? (isEnglish ? "Link copied" : "Länk kopierad") : (isEnglish ? `Share link: ${url}` : `Dela länk: ${url}`));
    if (navigator.share) {
      try {
        await navigator.share({ title, text, url });
      } catch (error) {
        if (!(error instanceof DOMException && error.name === "AbortError")) {
          /* Länken är redan kopierad. */
        }
      }
    }
  };

  const shareParking = (place: ParkingPlace) => shareCurrentViewOrPlace(place);

  const [deepLinkTarget] = useState(() => parseDeepLink(window.location.search));
  const deepLinkAppliedRef = useRef(false);
  const deepLinkSpotResolvedRef = useRef(false);
  const [deepLinkFallbackReady, setDeepLinkFallbackReady] = useState(false);

  // En delad plats länkas med id. Om id:t inte finns i den förladdade datan (t.ex. OCM/NOBIL)
  // väntar vi på att källan laddas innan vi ens tittar på närliggande koordinater – annars
  // kunde en helt annan parkering på samma gata öppnas.
  useEffect(() => {
    if (!deepLinkTarget?.spotId) return;
    const timer = window.setTimeout(() => setDeepLinkFallbackReady(true), 4500);
    return () => window.clearTimeout(timer);
  }, [deepLinkTarget]);

  // Återställ filter/område/gata från djuplänk direkt vid start.
  useEffect(() => {
    if (!deepLinkTarget || deepLinkAppliedRef.current || !mapReady) return;
    deepLinkAppliedRef.current = true;
    const ref = deepLinkTarget.reference;
    if (deepLinkTarget.filter) {
      setCategory(deepLinkTarget.filter);
      if (isTariffId(deepLinkTarget.filter)) setCalcTariff(deepLinkTarget.filter);
      void loadParkingAround(deepLinkTarget.filter);
    }
    if (deepLinkTarget.sort) setResultSort(deepLinkTarget.sort);
    if (deepLinkTarget.cleaning) setServiceTonightOnly(true);
    if (typeof deepLinkTarget.evPower === "number") setEvMinPower(deepLinkTarget.evPower);
    if (deepLinkTarget.evConnector) setEvConnector(deepLinkTarget.evConnector);
    if (deepLinkTarget.evOperator) setEvOperator(deepLinkTarget.evOperator);
    if (deepLinkTarget.evFree) setEvFreeOnly(true);
    if (deepLinkTarget.includeRestricted) setIncludeRestricted(true);
    if (deepLinkTarget.residentDistrict) setResidentDistrict(deepLinkTarget.residentDistrict);
    const queryValue = deepLinkTarget.query ?? deepLinkTarget.street;
    if (queryValue) {
      setQuery(queryValue);
      setPanelOpen(true);
    } else if (deepLinkTarget.area && !ref && deepLinkTarget.filter !== "resident") {
      setQuery(deepLinkTarget.area);
      setPanelOpen(true);
    }
        if (ref) {
      const position: LatLng = [ref.lat, ref.lng];
      const label = ref.label || deepLinkTarget.query || "Vald adress";
      const scope: AreaScope = { center: position, label, radiusKm: ref.radiusKm ?? AREA_SEARCH_RADIUS_KM };
      setSearchPosition(position);
      setSearchLabel(label);

      setMapReferenceCenter(position);
      setAreaScope(scope);
      setLimitToArea(true);
      setMapViewDirty(false);
      setSelectedParking(null);
      setPanelOpen(true);
      mapRef.current?.flyTo({ center: toLngLat(position), zoom: 14.2, duration: 700 });
      void fetchNearbyOsmParking(scope);
      void fetchOfficialRuleParking(["ptillaten", "prorelsehindrad", "pmotorcykel"], scope);
      void fetchApiParking();
      const kmText = scope.radiusKm.toString().replace(".", lang === "en" ? "." : ",");
      showNotice(lang === "en" ? `Shared view: ${label} · within ${kmText} km` : `Delad vy: ${label} · inom ${kmText} km`);
    } else if (deepLinkTarget.lat !== undefined && deepLinkTarget.lng !== undefined) {
      mapRef.current?.flyTo({ center: toLngLat([deepLinkTarget.lat, deepLinkTarget.lng]), zoom: 16, duration: 700 });
    }
  }, [deepLinkTarget, fetchApiParking, fetchNearbyOsmParking, fetchOfficialRuleParking, loadParkingAround, mapReady]);

  // Öppna exakt delad plats (även när dataset laddas in asynkront efter mapReady).
  useEffect(() => {
    if (!deepLinkTarget || deepLinkSpotResolvedRef.current || !mapReady) return;
    if (!deepLinkTarget.spotId && deepLinkTarget.lat === undefined) {
      deepLinkSpotResolvedRef.current = true;
      return;
    }
    const byId = deepLinkTarget.spotId ? displayParking.find((p) => p.id === deepLinkTarget.spotId) : undefined;
    const coordsAllowed = !deepLinkTarget.spotId || deepLinkFallbackReady;
    const byCoords = !byId && coordsAllowed && deepLinkTarget.lat !== undefined && deepLinkTarget.lng !== undefined
      ? displayParking.find((p) => distanceKm([p.lat, p.lng], [deepLinkTarget.lat!, deepLinkTarget.lng!]) < 0.04)
      : undefined;
    const match = byId ?? byCoords;
    if (match) {
      deepLinkSpotResolvedRef.current = true;
      setSelectedParking(match);
      mapRef.current?.flyTo({ center: toLngLat([match.lat, match.lng]), zoom: 16, duration: 800 });
      try { window.history.replaceState(null, "", window.location.pathname); } catch { /* ignore */ }
      return;
    }
    // Om platsen kommer från t.ex. OCM/NOBIL/ptillaten, ladda den om det inte gjorts ännu.
    if (deepLinkTarget.spotId?.startsWith("stockholm-open-data-") && !loadedGlobalRulesRef.current.has("ptillaten")) {
      void fetchAllOfficialRuleParking(["ptillaten", "prorelsehindrad", "pmotorcykel"]);
    } else if (deepLinkTarget.spotId?.startsWith("ocm-") || deepLinkTarget.spotId?.startsWith("nobil-")) {
      void fetchOcmCharging();
      void fetchNobilCharging();
    }
  }, [deepLinkTarget, deepLinkFallbackReady, displayParking, fetchAllOfficialRuleParking, fetchNobilCharging, fetchOcmCharging, mapReady]);

  // Dynamisk titel, beskrivning och delningsmetadata för platser, taxor, områden och sökningar.
  useEffect(() => {
    const isEnglish = lang === "en";
    const heading = selectedParking ? placeListCopy(selectedParking).heading : undefined;
    const refLabel = searchPosition && !query.trim() ? (searchLabel ?? "").trim() : "";
    let title = buildShareTitle(isEnglish, heading, category, query);
    if (!selectedParking && refLabel) {
      const labelName = isEnglish ? categoryLabelEn(category) : categoryLabel(category);
      title = category === "all"
        ? (isEnglish ? `Parking near ${refLabel} · ParkiSthlm` : `Parkering nära ${refLabel} · ParkiSthlm`)
        : (isEnglish ? `${labelName} near ${refLabel} · ParkiSthlm` : `${labelName} nära ${refLabel} · ParkiSthlm`);
    }
    let description = buildShareDescription(isEnglish);
    if (selectedParking) {
      const price = resolvePriceNow(selectedParking, new Date());
      description = buildShareDescription(isEnglish, heading, placeListCopy(selectedParking).detail, isEnglish ? price.labelEn : price.labelSv);
    } else if (query.trim()) {
      description = isEnglish
        ? `Parking near ${query.trim()} in Stockholm – compare price now, tariffs and street cleaning.`
        : `Parkering vid ${query.trim()} i Stockholm – jämför pris just nu, taxor och städtid.`;
    } else if (refLabel) {
      description = isEnglish
        ? `Parking near ${refLabel} in Stockholm – compare price now, tariffs and street cleaning.`
        : `Parkering nära ${refLabel} i Stockholm – jämför pris just nu, taxor och städtid.`;
    } else if (typeof category === "number") {
      description = isEnglish
        ? `Parking in Stockholm tariff ${category} – see current price, garages and street parking.`
        : `Parkering i Stockholm taxa ${category} – se pris just nu, garage och gatuparkering.`;
    } else if (category !== "all") {
      description = isEnglish
        ? `${categoryLabelEn(category)} in Stockholm – compare prices, charging and street cleaning.`
        : `${categoryLabel(category)} i Stockholm – jämför pris, laddning och städtid.`;
    }
    document.title = title;
    const setMeta = (selector: string, attr: string, value: string) => {
      const element = document.querySelector(selector);
      if (element) element.setAttribute(attr, value);
    };
    setMeta('meta[name="description"]', "content", description);
    setMeta('meta[property="og:title"]', "content", title);
    setMeta('meta[property="og:description"]', "content", description);
    setMeta('meta[name="twitter:title"]', "content", title);
    setMeta('meta[name="twitter:description"]', "content", description);
    setMeta('meta[property="og:url"]', "content", window.location.href);
    document.documentElement.lang = isEnglish ? "en" : "sv";
  }, [category, query, selectedParking, searchLabel, searchPosition]);

  const switchLanguageWithState = () => {
    try {
      // Språkbytet återställer aktuellt läge från sessionStorage – en gammal delad länk
      // i adressfältet ska inte kunna skriva över det.
      if (window.location.search) window.history.replaceState(null, "", window.location.pathname);
      const center = mapRef.current ? toLatLng(mapRef.current.getCenter()) : viewCenter;
      const zoom = mapRef.current ? mapRef.current.getZoom() : mapZoom;
      const stateSnapshot = {
        center,
        zoom,
        category,
        query,
        selectedParkingId: selectedParking?.id ?? null,
        resultSort,
        serviceTonightOnly,
        evMinPower,
        evConnector,
        evOperator,
        evFreeOnly,
        freeOnly,
        residentDistrict,
        includeRestricted,
        panelOpen,
        calcTariff,
        searchPosition,
        searchLabel,
        mapReferenceCenter,
        limitToArea,
        mapViewDirty,
        areaScope,
        selectedParking,
        filtersOpen,
      };
      sessionStorage.setItem("parksthlm-lang-state", JSON.stringify(stateSnapshot));
    } catch {
      /* sessionStorage otillgänglig */
    }
    setLang(lang === "en" ? "sv" : "en");
  };

  // Återställ tillstånd efter språkväxling så att användaren aldrig tappar sin plats eller sina filter.
  const pendingLangSpotIdRef = useRef<string | null>(null);
  useEffect(() => {
    try {
      const raw = sessionStorage.getItem("parksthlm-lang-state");
      if (!raw) return;
      sessionStorage.removeItem("parksthlm-lang-state");
      const snap = JSON.parse(raw) as {
        center?: LatLng;
        zoom?: number;
        category?: Category;
        query?: string;
        selectedParkingId?: string | null;
        resultSort?: ResultSort;
        serviceTonightOnly?: boolean;
        evMinPower?: number;
        evConnector?: EvConnectorFilter;
        evOperator?: string;
        evFreeOnly?: boolean;
        freeOnly?: boolean;
        residentDistrict?: string;
        includeRestricted?: boolean;
        panelOpen?: boolean;
        calcTariff?: TariffId;
        searchPosition?: LatLng | null;
        searchLabel?: string;
        mapReferenceCenter?: LatLng;
        limitToArea?: boolean;
        mapViewDirty?: boolean;
        areaScope?: AreaScope | null;
        selectedParking?: ParkingPlace | null;
        filtersOpen?: boolean;
      };
      if (snap.category !== undefined) setCategory(snap.category);
      if (snap.query !== undefined) setQuery(snap.query);
      if (snap.resultSort) setResultSort(snap.resultSort);
      if (typeof snap.serviceTonightOnly === "boolean") setServiceTonightOnly(snap.serviceTonightOnly);
      if (typeof snap.evMinPower === "number") setEvMinPower(snap.evMinPower);
      if (snap.evConnector) setEvConnector(snap.evConnector);
      if (snap.evOperator) setEvOperator(snap.evOperator);
      if (typeof snap.evFreeOnly === "boolean") setEvFreeOnly(snap.evFreeOnly);
      if (typeof snap.freeOnly === "boolean") setFreeOnly(snap.freeOnly);
      if (snap.residentDistrict) setResidentDistrict(snap.residentDistrict);
      if (typeof snap.includeRestricted === "boolean") setIncludeRestricted(snap.includeRestricted);
      if (typeof snap.panelOpen === "boolean") setPanelOpen(snap.panelOpen);
      if (snap.calcTariff) setCalcTariff(snap.calcTariff);
      if (snap.searchPosition) setSearchPosition(snap.searchPosition);
      if (snap.searchLabel) setSearchLabel(snap.searchLabel);
      if (snap.mapReferenceCenter) setMapReferenceCenter(snap.mapReferenceCenter);
      if (typeof snap.limitToArea === "boolean") setLimitToArea(snap.limitToArea);
      if (typeof snap.mapViewDirty === "boolean") setMapViewDirty(snap.mapViewDirty);
      if (snap.areaScope) setAreaScope(snap.areaScope);
      if (typeof snap.filtersOpen === "boolean") setFiltersOpen(snap.filtersOpen);
      if (snap.selectedParking) {
        setSelectedParking(snap.selectedParking);
        pendingLangSpotIdRef.current = snap.selectedParking.id;
      } else if (snap.selectedParkingId) {
        pendingLangSpotIdRef.current = snap.selectedParkingId;
      }
      if (snap.center && mapRef.current) {
        mapRef.current.jumpTo({ center: toLngLat(snap.center), zoom: snap.zoom ?? 13 });
      }
      // All data laddas redan vid starten, så språkbytet behöver inga nya nätanrop och
      // totalen förblir exakt densamma som före bytet.
    } catch {
      /* ogiltigt sparat tillstånd */
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapReady]);

  useEffect(() => {
    const id = pendingLangSpotIdRef.current;
    if (!id) return;
    const found = displayParking.find((p) => p.id === id);
    if (found) {
      pendingLangSpotIdRef.current = null;
      setSelectedParking(found);
    }
  }, [displayParking]);

  // Delade platser och kartpunkter har bara koordinater som adress – visa namnet först
  // så att platsen går att känna igen även i bilkortet.
  const coordOnlyAddress = selectedParking ? /^[-\d.]+,\s*[-\d.]+$/.test(selectedParking.address) : false;
  const parkedCarCandidate = parkedCar && parkedCarEditing && parkedCarKeepExisting
    ? {
      lat: parkedCar.lat,
      lng: parkedCar.lng,
      address: parkedCar.address,
      source: parkedCar.source ?? ("map" as const),
    }
    : selectedParking
    ? {
      lat: selectedParking.lat,
      lng: selectedParking.lng,
      address: coordOnlyAddress
        ? `${selectedParking.name} · ${selectedParking.address}`
        : `${selectedParking.address}, ${selectedParking.area}`,
      source: "parking" as const,
    }
    : userPosition
      ? { lat: userPosition[0], lng: userPosition[1], address: "Din GPS-position", source: "gps" as const }
      : clickedPosition
        ? { lat: clickedPosition[0], lng: clickedPosition[1], address: clickedAddress || "Vald kartposition", source: "map" as const }
        : searchPosition
          ? { lat: searchPosition[0], lng: searchPosition[1], address: areaScope?.label || "Sökt position", source: "search" as const }
          : { lat: viewCenter[0], lng: viewCenter[1], address: "Kartans mittpunkt", source: "map" as const };

  const openParkedCar = (edit = !parkedCar) => {
    clearNotice();
    setParkedCarNote(parkedCar?.note ?? "");
    setParkedCarSpot(parkedCar?.spot ?? "");
    setParkedCarKeepExisting(false);
    setParkedCarEditing(edit);
    setParkedCarOpen(true);
  };

  // "Uppdatera" på en gammal sparad bil behåller bilens plats och prisuppgifter.
  // "Parkera här" på en ny plats använder den valda platsen i stället.
  const startUpdatingSavedCar = () => {
    setParkedCarKeepExisting(true);
    setParkedCarEditing(true);
  };

  // Taxan på den plats som sparas: den valda parkeringen om det finns en, annars
  // taxekartan/gatumarkeringarna vid positionen. Snapshoten gör att nedräkningen
  // fungerar även efter att data hämtats på nytt eller telefonen varit offline.
  const parkedCarCandidateTariff = useMemo(() => {
    if (parkedCarCandidate.source === "parking" && selectedParking) {
      return isTariffId(selectedParking.tariff) ? selectedParking.tariff : null;
    }
    return tariffAtPosition([parkedCarCandidate.lat, parkedCarCandidate.lng])?.tariff ?? null;
  }, [parkedCarCandidate.lat, parkedCarCandidate.lng, parkedCarCandidate.source, selectedParking]);

  const parkedCarCandidateLabel = useMemo(() => {
    if (parkedCarCandidateTariff === null) return null;
    if (parkedCarCandidate.source === "parking" && selectedParking) return `Taxa ${parkedCarCandidateTariff} enligt kartan`;
    const point = tariffAtPosition([parkedCarCandidate.lat, parkedCarCandidate.lng]);
    return point?.street ? `Taxa ${parkedCarCandidateTariff} · ${point.street}` : `Taxa ${parkedCarCandidateTariff} enligt taxekartan`;
  }, [parkedCarCandidate.lat, parkedCarCandidate.lng, parkedCarCandidate.source, parkedCarCandidateTariff, selectedParking]);

  // P-hus har ofta en fast avgift i stället för taxa 1–5. Den siffran ska följa med
  // till bilkortet, annars står det "Taxa ej karterad" trots att priset syns i listan.
  const parkedCarCandidatePriceLabel = useMemo(() => {
    if (parkedCarCandidate.source === "parking" && selectedParking) {
      return selectedParking.free ? "Gratis" : placeTariffLabel(selectedParking);
    }
    return parkedCarCandidateTariff !== null ? `Taxa ${parkedCarCandidateTariff}` : null;
  }, [parkedCarCandidate.source, parkedCarCandidateTariff, selectedParking]);

  const resolveStreetAddressForCoords = useCallback(async (lat: number, lng: number, fallbackLabel: string): Promise<string> => {
    const nearestStreet = displayParking
      .filter((p) => p.kind === "street" && !/adress saknas|^[-\d.]+,\s*[-\d.]+$/i.test(p.address))
      .map((p) => ({ address: `${p.address}, ${p.area.replace(/^Stockholms stad · /i, "")}`, dist: distanceKm([lat, lng], [p.lat, p.lng]) }))
      .sort((a, b) => a.dist - b.dist)[0];
    if (nearestStreet && nearestStreet.dist < 0.08) return nearestStreet.address;
    if (!navigator.onLine) return fallbackLabel;
    try {
      const res = await fetchWithTimeout(
        `https://nominatim.openstreetmap.org/reverse?lat=${lat}&lon=${lng}&format=jsonv2&zoom=18&accept-language=${lang}`,
        undefined,
        5000,
      );
      if (res.ok) {
        const data = (await res.json()) as { address?: { road?: string; house_number?: string; pedestrian?: string; suburb?: string }; display_name?: string };
        const road = [data.address?.road || data.address?.pedestrian, data.address?.house_number].filter(Boolean).join(" ");
        const area = data.address?.suburb;
        if (road) return area ? `${road}, ${area}` : road;
        if (data.display_name) return data.display_name.split(",").slice(0, 2).join(", ");
      }
    } catch {
      /* fallback */
    }
    return fallbackLabel;
  }, [displayParking]);

  const quickParkAtPosition = (position: LatLng) => {
    const savedAt = Date.now();
    const point = tariffAtPosition(position);
    const tariff = point?.tariff ?? null;
    const tariffLabel = tariff !== null
      ? (point?.street ? `Taxa ${tariff} · ${point.street}` : `Taxa ${tariff} enligt taxekartan`)
      : null;
    const priceLabel = tariff !== null ? `Taxa ${tariff}` : null;
    const warning = findServiceWarningNear(displayParking, position[0], position[1], new Date(savedAt), SERVICE_WARNING_HOURS);
    const initialAddress = point?.street ? `${point.street}, Stockholm` : "Hämtar närmaste gatuadress…";
    setParkedCar({
      lat: position[0],
      lng: position[1],
      address: initialAddress,
      source: "gps",
      savedAt,
      note: "",
      spot: "",
      tariff,
      tariffLabel,
      priceLabel,
      reminder: parkedCar?.reminder ?? false,
      reminderLead: reminderLeadOf(parkedCar),
      reg: vehicleReg || null,
      maxMinutes: null,
      rateKrPerHour: null,
      freeParking: tariff !== null ? getCurrentPrice(tariff, new Date(savedAt)).amount === 0 : null,
      placeName: point?.street ?? null,
    });
    if (!point?.street) {
      void resolveStreetAddressForCoords(position[0], position[1], "GPS-position i Stockholm").then((resolved) => {
        setParkedCar((prev) => (prev && prev.savedAt === savedAt ? { ...prev, address: resolved } : prev));
      });
    }
    setParkedCarEditing(false);
    trackEvent("Bilens plats sparad", { kalla: "gps-quick" });
    const savedMessage = tariff
      ? `Bilens plats sparades · ${getCurrentPrice(tariff).label}`
      : "Bilens plats sparades";
    showNotice(warning
      ? `${savedMessage} · Servicetid ${formatServiceOccurrence(warning.occurrence, new Date(savedAt))}: ${warning.place.address}`
      : savedMessage);
  };

  const saveParkedCar = () => {
    const savedAt = Date.now();
    const keepExisting = Boolean(parkedCar && parkedCarEditing && parkedCarKeepExisting);
    const nextTariff = parkedCarCandidateTariff ?? (keepExisting ? parkedCar?.tariff ?? null : null);
    const candidateWarning = findServiceWarningNear(
      displayParking,
      parkedCarCandidate.lat,
      parkedCarCandidate.lng,
      new Date(savedAt),
      SERVICE_WARNING_HOURS,
    );
    const needsLookup = /GPS-position|Kartans mittpunkt|adress saknas|^[-\d.]+,\s*[-\d.]+$/i.test(parkedCarCandidate.address);
    const savedMoment = new Date(savedAt);
    const selectedPriceSnapshot = parkedCarCandidate.source === "parking" && selectedParking
      ? resolvePriceNow(selectedParking, savedMoment)
      : null;
    const selectedIsFree = selectedPriceSnapshot
      ? selectedPriceSnapshot.status === "free_verified" || selectedPriceSnapshot.status === "free_unverified"
      : parkedCarCandidate.source === "parking" && selectedParking
        ? selectedParking.free
        : parkedCarCandidateTariff !== null
          ? getCurrentPrice(parkedCarCandidateTariff, savedMoment).amount === 0
          : null;
    const selectedRate = parkedCarCandidate.source === "parking" && selectedParking
      ? hourlyRateForPlace(selectedParking, savedMoment)
      : null;
    setParkedCar({
      ...parkedCarCandidate,
      savedAt,
      note: parkedCarNote.trim(),
      spot: parkedCarSpot.trim(),
      tariff: nextTariff,
      tariffLabel: keepExisting ? (parkedCarCandidateLabel ?? parkedCar?.tariffLabel ?? null) : parkedCarCandidateLabel,
      priceLabel: keepExisting ? (parkedCar?.priceLabel ?? parkedCarCandidatePriceLabel) : parkedCarCandidatePriceLabel,
      // Påminnelsevalet följer med mellan parkeringar – den som vill ha påminnelse vill ha det varje gång.
      reminder: parkedCar?.reminder ?? false,
      reminderLead: reminderLeadOf(parkedCar),
      reg: vehicleReg || null,
      maxMinutes: keepExisting ? (parkedCar?.maxMinutes ?? null) : (parkedCarCandidate.source === "parking" ? (selectedParking?.maxMinutes ?? null) : null),
      rateKrPerHour: keepExisting ? (parkedCar?.rateKrPerHour ?? selectedRate) : selectedRate,
      freeParking: keepExisting ? (parkedCar?.freeParking ?? selectedIsFree) : selectedIsFree,
      placeName: keepExisting ? (parkedCar?.placeName ?? null) : (parkedCarCandidate.source === "parking" && selectedParking ? placeListCopy(selectedParking).heading : null),
    });
    if (needsLookup) {
      void resolveStreetAddressForCoords(parkedCarCandidate.lat, parkedCarCandidate.lng, parkedCarCandidate.address).then((resolved) => {
        setParkedCar((prev) => (prev && prev.savedAt === savedAt ? { ...prev, address: resolved } : prev));
      });
    }
    setParkedCarEditing(false);
    setParkedCarKeepExisting(false);
    trackEvent("Bilens plats sparad", { kalla: parkedCarCandidate.source });
    const savedMessage = nextTariff
      ? `Bilens plats sparades · ${getCurrentPrice(nextTariff).label}`
      : "Bilens plats sparades";
    showNotice(candidateWarning
      ? `${savedMessage} · Servicetid ${formatServiceOccurrence(candidateWarning.occurrence, new Date(savedAt))}: ${candidateWarning.place.address}`
      : savedMessage);
  };

  const toggleParkingReminder = () => {
    if (!parkedCar) return;
    const next = !parkedCar.reminder;
    setParkedCar({ ...parkedCar, reminder: next, reminderLead: reminderLeadOf(parkedCar) });
    if (!next) {
      showNotice("Påminnelsen är avstängd");
      return;
    }
    // Behörigheten frågas bara om när påminnelsen faktiskt slås på: webbläsarnotis på
    // webben, riktig systemnotis i den inbyggda appen.
    void requestNotificationPermission();
    showNotice(`Påminnelse på · ${reminderLeadOf(parkedCar)} min innan avgiften ändras eller servicetiden börjar`);
  };

  const startDiscTimer = () => {
    if (!selectedParking) return;
    setDiscTimer({
      endsAt: Date.now() + discMinutes * 60_000,
      minutes: discMinutes,
      placeId: selectedParking.id,
      placeName: selectedParking.name,
    });
    discWarnedRef.current = null;
    discFiredRef.current = null;
    trackEvent("P-skiva startad", { minuter: discMinutes });
    // Behörigheten frågas bara om när påminnelsen faktiskt slås på: webbläsarnotis på
    // webben, riktig systemnotis i den inbyggda appen.
    void requestNotificationPermission();
    showNotice(`P-skiva startad · ${formatDuration(discMinutes * 60_000)} – du får en notis när tiden går ut`);
  };

  const cancelDiscTimer = () => {
    setDiscTimer(null);
    // Ingen nedräkning kvar att visa – fäll ihop rutan igen så att kortet blir kompakt.
    setDiscOpen(false);
    showNotice("P-skivan avbröts");
  };

  // Stänger av eller slår på P-skivan. Avstängd betyder att blocket med maxtid och timer
  // försvinner från alla platskort och att en pågående nedräkning tas bort, så att inga
  // P-skivepåminnelser kommer.
  const setDiscTimerEnabled = (enabled: boolean) => {
    setDiscEnabled(enabled);
    localStorage.setItem(DISC_ENABLED_STORAGE_KEY, enabled ? "true" : "false");
    if (enabled) {
      // Tillbaka till den kompakta knappen, inte en utfälld ruta.
      setDiscOpen(false);
      showNotice("P-skiva påslagen – P-skiveknappen visas på platskorten");
      return;
    }
    if (discTimer) setDiscTimer(null);
    trackEvent("P-skiva avstängd");
    // Ett misstryck ska gå att ångra direkt, annars ligger inställningen kvar under Bil.
    showNotice("P-skiva avstängd – slå på igen under Bil", {
      label: "Ångra",
      run: () => setDiscTimerEnabled(true),
    });
  };

  // P-skiva: varna 10 min innan och notifiera när tiden går ut. Appen måste vara öppen.
  useEffect(() => {
    if (!discTimer) return;
    const msLeft = discTimer.endsAt - clock;
    if (msLeft <= 0) {
      if (discFiredRef.current === discTimer.endsAt) return;
      discFiredRef.current = discTimer.endsAt;
      notifyParkedCar(`P-skivan har gått ut (${discTimer.placeName}). Flytta bilen.`, "parksthlm-disc");
      void maybeRequestInAppReview(discTimer.minutes * 60_000);
      return;
    }
    if (msLeft <= DISC_WARN_MINUTES * 60_000 && discWarnedRef.current !== discTimer.endsAt) {
      discWarnedRef.current = discTimer.endsAt;
      notifyParkedCar(`${DISC_WARN_MINUTES} min kvar på P-skivan (${discTimer.placeName}).`, "parksthlm-disc-warn");
    }
  }, [clock, discTimer, notifyParkedCar]);

  const setReminderLead = (lead: ReminderLeadMinutes) => {
    if (!parkedCar) return;
    setParkedCar({ ...parkedCar, reminder: true, reminderLead: lead });
    parkingReminderFiredRef.current = null;
    serviceReminderFiredRef.current = null;
    showNotice(`Påminnelse ${lead} min innan avgiften ändras eller servicetiden börjar`);
  };

  const parkedCarAsPlace = parkedCar ? {
    id: "saved-parked-car",
    name: "Min parkerade bil",
    address: parkedCar.address,
    area: "Stockholm",
    lat: parkedCar.lat,
    lng: parkedCar.lng,
    kind: "surface" as const,
    tariff: null,
    free: false,
    priceText: "Sparad position",
    note: parkedCar.note || "Din sparade parkeringsposition.",
    source: "local" as const,
  } satisfies ParkingPlace : null;

  const returnToParkedCar = () => {
    if (!parkedCar) return;
    setParkedCarOpen(false);
    setPanelOpen(false);
    setSelectedParking(null);
    setSelectedZone(null);
    setClickedPosition(null);
    mapRef.current?.flyTo({ center: toLngLat([parkedCar.lat, parkedCar.lng]), zoom: 17, duration: 800 });
  };

  const saveVehicleProfile = () => {
    const reg = normalizeReg(vehicleRegDraft);
    setVehicleProfile(vehicleProfileDraft);
    localStorage.setItem(VEHICLE_PROFILE_STORAGE_KEY, JSON.stringify(vehicleProfileDraft));
    setVehicleReg(reg);
    localStorage.setItem(VEHICLE_REG_STORAGE_KEY, JSON.stringify(reg));
    selectCategory(VEHICLE_PROFILES[vehicleProfileDraft].filter);
    setVehicleProfileOpen(false);
    showNotice(`${VEHICLE_PROFILES[vehicleProfileDraft].label} sparad${reg ? ` · ${reg}` : ""} – relevant filter är aktivt`);
  };

  // Stänger det översta öppna lagret (modal, kort eller körläge) i den ordning användaren
  // förväntar sig – samma sak som att trycka på stäng-knappen. Returnerar true om något
  // faktiskt stängdes, vilket Android-knappen Tillbaka behöver veta.
  const closeTopLayer = useCallback(() => {
    if (navTarget) { setNavTarget(null); return true; }
    if (offlineDialogOpen) { setOfflineDialogOpen(false); return true; }
    if (pwaInstallOpen) { dismissPwaInstall(); return true; }
    if (vehicleProfileOpen) { setVehicleProfileOpen(false); return true; }
    if (parkedCarOpen) { setParkedCarOpen(false); return true; }
    if (favoritesOpen) { setFavoritesOpen(false); return true; }
    if (infoOpen) { setInfoOpen(false); return true; }
    if (selectedParking) { setSelectedParking(null); return true; }
    if (clickedPosition) { setClickedPosition(null); return true; }
    if (selectedZone) { setSelectedZone(null); return true; }
    if (routeInfo) { clearRoute(); return true; }
    return false;
  }, [
    clearRoute,
    clickedPosition,
    dismissPwaInstall,
    favoritesOpen,
    infoOpen,
    navTarget,
    offlineDialogOpen,
    parkedCarOpen,
    pwaInstallOpen,
    routeInfo,
    selectedParking,
    selectedZone,
    vehicleProfileOpen,
  ]);

  // Android har en systemknapp för Tillbaka i stället för Escape. Den stänger samma lager;
  // är inget öppet minimeras appen så att kartan finns kvar när du kommer tillbaka.
  useEffect(() => {
    let cleanup: (() => void) | null = null;
    let cancelled = false;
    void registerAndroidBackButton(closeTopLayer).then((remove) => {
      if (cancelled) remove();
      else cleanup = remove;
    });
    return () => {
      cancelled = true;
      cleanup?.();
    };
  }, [closeTopLayer]);

  // Escape stänger det översta öppna lagret – samma funktion som Android-knappen använder.
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      closeTopLayer();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [closeTopLayer]);

  // Flytta in fokus i dialogen när den öppnas och tillbaka till knappen som öppnade den.
  const anyDialogOpen = favoritesOpen || parkedCarOpen || vehicleProfileOpen || infoOpen || offlineDialogOpen || pwaInstallOpen;
  useEffect(() => {
    if (!anyDialogOpen) return;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const frame = window.requestAnimationFrame(() => {
      const dialogs = document.querySelectorAll<HTMLElement>('[role="dialog"]');
      const dialog = dialogs[dialogs.length - 1];
      const target = dialog?.querySelector<HTMLElement>('button, [href], input, [tabindex]:not([tabindex="-1"])');
      (target ?? dialog)?.focus();
    });
    return () => {
      window.cancelAnimationFrame(frame);
      previousFocus?.focus();
    };
  }, [anyDialogOpen]);

  const sortOptions = category === "ev" ? EV_RESULT_SORTS : RESULT_SORTS;

  useEffect(() => {
    if (category !== "ev" && resultSort === "power") setResultSort("distance");
  }, [category, resultSort]);

  const sortedResults = useMemo(() => {
    if (resultSort === "distance") return searchMatches;
    if (resultSort === "power") {
      return [...searchMatches].sort((first, second) => evMaxPower(second.place) - evMaxPower(first.place) || first.distance - second.distance);
    }
    const now = new Date(clock);
    if (resultSort === "price") {
      // Beräkna sorteringsnyckeln en gång per plats i stället för vid varje jämförelse.
      return searchMatches
        .map((entry) => ({
          entry,
          rank: category === "ev" ? evPriceSortRank(entry.place, now) : resolvePriceNow(entry.place, now).sortRank,
        }))
        .sort((a, b) => a.rank - b.rank || a.entry.distance - b.entry.distance)
        .map((item) => item.entry);
    }
    // "Gratis nu" är ett verkligt filter: visa endast platser som är gratis just nu
    // (verifierade gratis först, sedan ev. osäkra OSM-gratis) – aldrig betalplatser.
    const freeEntries: Array<{ entry: (typeof searchMatches)[number]; tier: number }> = [];
    for (const entry of searchMatches) {
      const p = resolvePriceNow(entry.place, now);
      if (p.priceUncertain) continue;
      const isMatch = category === "ev"
        ? Boolean(p.evPriceFree || p.evPriceIncluded)
        : (p.status === "free_verified" || p.status === "free_unverified");
      if (!isMatch) continue;
      freeEntries.push({ entry, tier: category === "ev" || p.status === "free_verified" ? 0 : 1 });
    }
    return freeEntries
      .sort((a, b) => a.tier - b.tier || a.entry.distance - b.entry.distance)
      .map((item) => item.entry);
  }, [category, clock, resultSort, searchMatches]);

  const parkedCarAgeMs = parkedCar ? Math.max(0, clock - parkedCar.savedAt) : 0;
  const parkedCarIsOld = parkedCarAgeMs > 24 * 60 * 60 * 1000;
  const parkedCarMaxRemainingMs = parkedCar?.maxMinutes ? parkedCar.maxMinutes * 60_000 - parkedCarAgeMs : null;
  const parkedCarEstimatedFee = useMemo((): { total: number } | null => {
    if (!parkedCar) return null;
    if (parkedCar.freeParking) return { total: 0 };
    if (parkedCarTariff) return calculateTariffFee(parkedCarTariff, new Date(parkedCar.savedAt), new Date(clock));
    const labelRate = /(\d+(?:[.,]\d+)?)\s*kr\s*\/\s*tim/i.exec(parkedCar.priceLabel ?? "");
    const fallbackRate = parkedCar.rateKrPerHour ?? (labelRate ? Number(labelRate[1].replace(",", ".")) : null);
    if (fallbackRate != null && Number.isFinite(fallbackRate) && fallbackRate >= 0) {
      return { total: (parkedCarAgeMs / 3_600_000) * fallbackRate };
    }
    return null;
  }, [clock, parkedCar, parkedCarAgeMs, parkedCarTariff]);

  const resultKey = `${category}|${freeOnly ? "freecombo" : ""}|${query}|${limitToArea ? areaScope?.label ?? "" : ""}|${serviceTonightOnly ? "service" : "all"}|${residentDistrict}|${evMinPower}|${evConnector}|${evOperator}|${evFreeOnly}|${includeRestricted ? "incl" : ""}|${vehicleProfile}|${resultSort}`;
  const resultListRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    // Gammal "syns i kartvyn"-siffra får aldrig visas mot en ny total.
    setVisibleMapCount(-1);
    const el = resultListRef.current;
    if (!el) return;
    el.scrollTop = 0;
    const scroller = el.closest(".side-panel, .panel-body, .results-scroll") as HTMLElement | null;
    if (scroller) scroller.scrollTop = 0;
  }, [resultKey]);
  const resultLimit = resultWindow.key === resultKey ? resultWindow.limit : RESULTS_PAGE_SIZE;
  const visibleResults = sortedResults.slice(0, resultLimit);
  const hiddenResultCount = sortedResults.length - visibleResults.length;
  const liveClockLabel = formatClock(new Date(lastUpdatedAt));
  const selectedPriceNow = selectedParking ? resolvePriceNow(selectedParking, new Date(clock)) : null;
  const isEnglish = lang === "en";
  const isBusyLoading = bootLoading || areaLoading;
  // Noten i platskortet visar bara sådant som inte redan står i pristabellen. När
  // platsen har en lista med besökspriser räcker "Ordinarie pris & avgiftstider" ovan.
  const selectedParkingHasPriceList = Boolean(selectedParking?.visitorPrices?.length || selectedParking?.visitorIntervals?.length);
  const selectedParkingNote = selectedParking
    ? selectedParkingTariff
      ? (isEnglish ? (selectedPriceNow?.ordinaryEn ?? tr(selectedParking.note ?? "")) : TARIFFS[selectedParkingTariff].hours)
      : selectedParkingHasPriceList
        ? ""
        : (isEnglish ? tr(selectedParking.note ?? "") : (selectedParking.note ?? ""))
    : "";
  const baseCategoryLabel = isEnglish ? categoryLabelEn(category) : categoryLabel(category);
  const currentCategoryLabel = baseCategoryLabel
    + (freeOnly ? (isEnglish ? " + Free" : " + Gratis") : "");
  const cleaningLabel = isEnglish ? "Street cleaning soon" : "Städtid snart";
  const scopeLabelForHeading = limitToArea && areaScope
    ? (() => {
        const raw = areaScope.label;
        const isLiveMapView = raw === "aktuell kartvy" || raw === "current map view";
        if (isLiveMapView) {
          if (!mapViewDirty) return isEnglish ? "current map view" : "aktuell kartvy";
          return isEnglish ? "previous map view" : "föregående kartvy";
        }
        const radiusText = areaScope.radiusKm > 0
          ? ` · ${isEnglish ? "within" : "inom"} ${areaScope.radiusKm.toString().replace(".", isEnglish ? "." : ",")} km`
          : "";
        if (mapViewDirty) return `${raw}${radiusText} (${isEnglish ? "previous view" : "föregående vy"})`;
        return `${raw}${radiusText}`;
      })()
    : null;
  const resultsHeadingText = sortedResults.length === 0
    ? `${currentCategoryLabel}${serviceTonightOnly ? (isEnglish ? " + Street cleaning soon" : " + Städtid snart") : ""}${isEnglish ? " – 0 results" : " – 0 träffar"}`
    : `${scopeLabelForHeading
        ? `${currentCategoryLabel} ${isEnglish ? "near" : "nära"} ${scopeLabelForHeading}`
        : query.trim()
          ? (category === "all"
              ? (isEnglish ? `Results for "${query.trim()}"` : `Träffar för "${query.trim()}"`)
              : (isEnglish ? `"${query.trim()}" in ${currentCategoryLabel}` : `"${query.trim()}" i ${currentCategoryLabel}`))
          : (isEnglish ? `${currentCategoryLabel} in Stockholm` : `${currentCategoryLabel} i Stockholm`)}${serviceTonightOnly ? ` · ${cleaningLabel}` : ""}`;

  const activeChips: Array<{ id: string; label: string; clear: () => void }> = [];
  if (category !== "all") {
    activeChips.push({
      id: "cat",
      label: baseCategoryLabel,
      clear: () => {
        clearNotice();
        // I Gratis + Elbil tar Elbil-chipet bort bara Elbil-delen.
        setCategory(freeOnly ? "free" : "all");
        setFreeOnly(false);
        setEvMinPower(0);
        setEvConnector("all");
        setEvOperator("all");
        setEvFreeOnly(false);
        setResidentDistrict("all");
        setResultSort("distance");
      },
    });
  }
  if (freeOnly) {
    activeChips.push({
      id: "freecombo",
      label: isEnglish ? "Free" : "Gratis",
      clear: () => setFreeOnly(false),
    });
  }
  if (serviceTonightOnly) {
    activeChips.push({ id: "clean", label: `${cleaningLabel} ⚠`, clear: () => setServiceTonightOnly(false) });
  }
  if (evMinPower > 0) {
    activeChips.push({ id: "evkw", label: isEnglish ? `At least ${evMinPower} kW` : `Minst ${evMinPower} kW`, clear: () => setEvMinPower(0) });
  }
  if (evConnector !== "all") {
    activeChips.push({ id: "evconn", label: isEnglish ? `Connector: ${evConnector.toUpperCase()}` : `Kontakt: ${evConnector.toUpperCase()}`, clear: () => setEvConnector("all") });
  }
  if (evOperator !== "all") {
    activeChips.push({ id: "evop", label: isEnglish ? `Operator: ${evOperator}` : `Operatör: ${evOperator}`, clear: () => setEvOperator("all") });
  }
  if (evFreeOnly) {
    activeChips.push({ id: "evfree", label: isEnglish ? "Free charging only" : "Endast gratis laddning", clear: () => setEvFreeOnly(false) });
  }
  if (category === "resident" && residentDistrict !== "all") {
    activeChips.push({ id: "resdist", label: isEnglish ? `Resident: ${residentDistrict}` : `Boende: ${residentDistrict}`, clear: () => setResidentDistrict("all") });
  }
  if (searchPosition) {
    activeChips.push({
      id: "searchpos",
      label: (isEnglish ? `Area: ${searchLabel || "Selected address"}` : `Område: ${searchLabel || "Vald adress"}`)
        + (areaScope?.radiusKm ? ` · ${isEnglish ? "within" : "inom"} ${areaScope.radiusKm.toString().replace(".", isEnglish ? "." : ",")} km` : ""),
      clear: () => {
        setSearchPosition(null);
        setSearchLabel(undefined);
        setLimitToArea(false);
        setAreaScope(null);
      },
    });
  } else if (limitToArea && areaScope) {
    activeChips.push({
      id: "scope",
      label: isEnglish ? `Area: ${areaScope.label}` : `Område: ${areaScope.label}`,
      clear: () => {
        setLimitToArea(false);
        setAreaScope(null);
      },
    });
  }
  if (query.trim()) {
    activeChips.push({ id: "query", label: isEnglish ? `Search: "${query.trim()}"` : `Sök: "${query.trim()}"`, clear: () => setQuery("") });
  }

  return (
    <main className={`app-shell ${online ? "is-online" : "is-offline"}`}>
      <IntroVideo />
      <div ref={mapNodeRef} className="map-canvas" aria-label="Karta över parkeringsplatser och taxeområden i Stockholm" />

      <section className={`map-panel ${panelOpen ? "panel-open" : ""} ${searchFocused ? "search-active" : ""} ${panelCollapsed ? "is-collapsed" : ""} ${filtersOpen ? "filters-open" : ""}`} aria-label="Parkeringssökning">
        <header className="brand-row">
          <button className="mobile-menu" type="button" onClick={() => setPanelOpen((open) => !open)} aria-label={panelOpen ? "Stäng parkeringslistan" : "Öppna parkeringslistan"}>
            {panelOpen ? <X size={20} /> : <Menu size={20} />}
          </button>
          <button className="brand" type="button" aria-label={lang === "en" ? "ParkiSthlm – show Stockholm" : "ParkiSthlm – visa Stockholm"} onClick={() => { setMapReferenceCenter(STOCKHOLM_CENTER); setMapViewDirty(false); mapRef.current?.flyTo({ center: toLngLat(STOCKHOLM_CENTER), zoom: 13, duration: 1000 }); }}>
            <span className="brand-mark"><img src={`${import.meta.env.BASE_URL}icon-96.png`} alt="" width={40} height={40} /></span>
            <span><strong>ParkiSthlm</strong><small>Stockholm · Taxor &amp; platser</small></span>
          </button>
          <button
            className={`connection ${online ? (dataMode === "saved" ? "saved" : "online") : "offline"} ${isBusyLoading ? "is-loading" : ""}`}
            type="button"
            onClick={() => {
              if (!online) {
                showNotice(lang === "en" ? "Offline – saved data is shown" : "Offline – sparade data visas");
                return;
              }
              void refreshLive();
            }}
            disabled={isBusyLoading}
            aria-label={online
              ? (isEnglish
                  ? `${dataMode === "saved" ? "Saved data" : "Live"}, last updated ${liveClockLabel}. Tap to refresh without changing your filters.`
                  : `${dataMode === "saved" ? "Sparad data" : "Live"}, senast uppdaterad ${liveClockLabel}. Tryck för att uppdatera utan att ändra filtren.`)
              : (isEnglish ? "Offline" : "Offline")}
            title={online
              ? (isEnglish
                  ? `Last updated ${liveClockLabel} – refresh for the current filters`
                  : `Senast uppdaterad ${liveClockLabel} – uppdatera för samma filter och urval`)
              : (isEnglish ? "Offline mode" : "Offline-läge")}
          >
            {online ? (isBusyLoading ? <RefreshCw className="spin" size={14} /> : <Wifi size={14} />) : <WifiOff size={14} />}
            <span>{online
              ? (bootLoading
                  ? (isEnglish ? "Loading..." : "Laddar...")
                  : areaLoading
                    ? (isEnglish ? "Updating..." : "Uppdaterar...")
                    : `${dataMode === "saved" ? (isEnglish ? "Saved" : "Sparad") : "Live"} · ${liveClockLabel}`)
              : "Offline"}</span>
          </button>
          <button className="theme-toggle lang-toggle" type="button" onClick={switchLanguageWithState} aria-label={lang === "en" ? "Byt till svenska" : "Switch to English"} translate="no">
            <span className="lang-flag">{lang === "en" ? <FlagSE /> : <FlagGB />}</span>
            {lang === "en" ? "SV" : "EN"}
          </button>
          <button className="theme-toggle" type="button" onClick={() => setDarkMode(!darkMode)} aria-label="Växla tema">
            {darkMode ? <Sun size={17} /> : <Moon size={17} />}
          </button>
        </header>

        <form className="search-box" onSubmit={handleSearch} ref={searchFormRef} role="search">
          <Search size={21} aria-hidden="true" />
          <input
            value={query}
            onFocus={() => {
              if (skipNextSearchFocusRef.current) {
                skipNextSearchFocusRef.current = false;
                return;
              }
              setSearchFocused(true);
            }}
            onClick={() => setSearchFocused(true)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                setSearchFocused(false);
                event.currentTarget.blur();
              } else if (event.key === "ArrowDown") {
                const firstSuggestion = document.querySelector<HTMLElement>(".search-suggestions button");
                if (firstSuggestion) {
                  event.preventDefault();
                  firstSuggestion.focus();
                }
              }
            }}
            onBlur={(event) => {
              const next = event.relatedTarget;
              if (next instanceof HTMLElement && (event.currentTarget.parentElement?.contains(next) || next.closest(".search-suggestions"))) return;
              // Vänta en kort stund så att klick på ett sökförslag hinner registreras.
              window.setTimeout(() => {
                const active = document.activeElement;
                if (active instanceof HTMLElement && (searchFormRef.current?.contains(active) || active.closest(".search-suggestions"))) return;
                setSearchFocused(false);
              }, 150);
            }}
            onChange={(event) => {
              const nextValue = event.target.value;
              clearNotice();
              geocodeRequestRef.current += 1;
              setSearching(false);
              // Sökord och kategori kombineras. Ett chip som tas bort rensar aldrig söktexten.
              setQuery(nextValue);
              setSearchLocations([]);
            }}
            placeholder={isEnglish ? "Search address, street or rate" : "Sök adress, gata eller taxa"}
            aria-label={isEnglish ? "Search for address, area or parking" : "Sök efter adress, område eller parkering"}
          />
          {query.length > 0 && (
            <button type="button" className="clear-search" onClick={() => { clearNotice(); setQuery(""); setSearchLocations([]); }} aria-label={isEnglish ? "Clear search" : "Rensa sökning"}>
              <X size={17} />
            </button>
          )}
          <button className="search-submit" type="submit" aria-label={lang === "en" ? "Search" : "Sök"}>
            {searching ? <RefreshCw className="spin" size={18} /> : <Search size={18} />}
          </button>
        </form>

        {didYouMeanSuggestion ? (
          <div className="did-you-mean-bar">
            <span>{lang === "en" ? "Did you mean" : "Menade du"}</span>
            <button
              type="button"
              onClick={() => {
                setQuery(didYouMeanSuggestion);
                setSearchFocused(false);
                window.setTimeout(() => searchFormRef.current?.requestSubmit(), 60);
              }}
            >
              {didYouMeanSuggestion}?
            </button>
          </div>
        ) : null}

        <div className="quick-filters" aria-label={isEnglish ? "Quick filters" : "Snabbfilter"}>
          <button
            className={category === "all" && !serviceTonightOnly && !freeOnly ? "active" : ""}
            onClick={() => selectCategory("all")}
            type="button"
            title={isEnglish ? "Reset filters, search and vehicle profile to Car" : "Återställ filter, sökning och fordonsprofil till Bil"}
            aria-label={isEnglish ? "All – reset filters, search and vehicle profile to Car" : "Alla – återställ filter, sökning och fordonsprofil till Bil"}
          >
            {isEnglish ? "All" : "Alla"}
          </button>
          <button className={category === "garage" ? "active" : ""} onClick={() => selectCategory("garage")} type="button"><Warehouse size={15} /> Garage</button>
          <button className={category === "street" ? "active" : ""} onClick={() => selectCategory("street")} type="button"><Route size={15} /> {isEnglish ? "Street" : "Gata"}</button>
          <button className={category === "free" || freeOnly ? "active" : ""} onClick={() => selectCategory("free")} type="button" aria-pressed={category === "free" || freeOnly}>{isEnglish ? "Free" : "Gratis"}</button>
          <button className={category === "disabled" ? "active" : ""} onClick={() => selectCategory("disabled")} type="button">{isEnglish ? "Disabled" : "Rörelsehindrad"}</button>
          <button className={category === "ev" ? "active" : ""} onClick={() => selectCategory("ev")} type="button" aria-pressed={category === "ev"}>{isEnglish ? "EV" : "Elbil"}</button>
          <button className={category === "mc" ? "active" : ""} onClick={() => selectCategory("mc")} type="button" translate="no"><Bike size={15} /> MC</button>
          <button className={category === "resident" ? "active" : ""} onClick={() => selectCategory("resident")} type="button">{isEnglish ? "Resident" : "Boende"}</button>
          <button
            className={serviceTonightOnly ? "active cleaning-warn" : ""}
            onClick={() => { clearNotice(); setServiceTonightOnly((active) => !active); setPanelOpen(true); }}
            type="button"
            aria-pressed={serviceTonightOnly}
            title={lang === "en" ? "Risk filter: streets where the car must be moved within 24 hours. Does not mean parking is safe overnight." : "Riskfilter: gator där bilen kan behöva flyttas inom 24 timmar. Betyder inte att det är säkert att parkera över natten."}
          >
            <Clock3 size={15} /> {lang === "en" ? "Street cleaning soon ⚠" : "Städtid snart ⚠"}
          </button>
          <button className="filter-button" onClick={() => setFiltersOpen((open) => !open)} type="button" aria-expanded={filtersOpen}>
            <SlidersHorizontal size={15} /> {isEnglish ? "Tariffs" : "Taxor"} <ChevronDown size={14} />
          </button>
        </div>

        {activeChips.length > 0 ? (
          <div className="active-chips" aria-label={isEnglish ? "Active filters" : "Aktiva filter"}>
            {activeChips.map((chip) => (
              <button key={chip.id} type="button" className="filter-chip" onClick={() => { clearNotice(); chip.clear(); }} aria-label={isEnglish ? `Remove filter ${chip.label}` : `Ta bort filter ${chip.label}`}>
                <span>{chip.label}</span>
                <X size={13} />
              </button>
            ))}
          </div>
        ) : null}

        <div className="filter-anchor">
        {filtersOpen ? <button type="button" className="filter-scrim" aria-label={isEnglish ? "Close tariff panel" : "Stäng taxepanelen"} onClick={() => setFiltersOpen(false)} /> : null}
        <AnimatePresence initial={false}>
          {filtersOpen && (
            <motion.div
              className="tariff-filter"
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: "auto", opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={{ duration: 0.25 }}
            >
              <div className="filter-heading"><span>{isEnglish ? "Choose tariff zone" : "Välj taxeområde"}</span><small>{isEnglish ? "Price now" : "Pris just nu"}</small></div>
              <div className="tariff-grid">
                {([1, 2, 3, 4, 5] as TariffId[]).map((tariff) => {
                  const current = getCurrentPrice(tariff);
                  return (
                    <button
                      key={tariff}
                      type="button"
                      className={category === tariff ? "active" : ""}
                      onClick={() => selectCategory(tariff, true)}
                      style={{ "--tariff-color": TARIFFS[tariff].color } as React.CSSProperties}
                    >
                      <span className="tariff-number">{tariff}</span>
                      <span><strong>{isEnglish ? `Tariff ${tariff}` : `Taxa ${tariff}`}</strong><small>{current.amount === 0 ? (isEnglish ? "Free now" : "Gratis nu") : `${current.amount} ${isEnglish ? "SEK/h" : "kr/tim"}`}</small></span>
                    </button>
                  );
                })}
              </div>
              <button type="button" className={`street-toggle ${category === "street" ? "active" : ""}`} onClick={() => selectCategory("street")}>
                <Route size={16} /> {isEnglish ? "Show street and surface parking only" : "Visa endast gatu- och markparkering"}
              </button>
              {category === "resident" && residentDistricts.length > 0 ? (
                <div className="resident-filter">
                  <label>
                    <span>Boendeområde</span>
                    <select value={residentDistrict} onChange={(event) => setResidentDistrict(event.target.value)} aria-label="Välj boendeområde">
                      <option value="all">Alla boendeområden</option>
                      {residentDistricts.map((district) => (
                        <option key={district} value={district}>{district}</option>
                      ))}
                    </select>
                  </label>
                  <small>Områdena kommer från stadsdelsnamnen i föreskrifterna. Boendetaxan visas per plats eftersom den kan skilja sig mellan taxor.</small>
                </div>
              ) : null}
              <div className="fee-calculator" aria-label="P-avgiftskalkylator">
                <div className="filter-heading"><span>P-avgiftskalkylator</span><small>Exakt timpris</small></div>
                <div className="calculator-inputs">
                  <label><span>Från</span><input type="datetime-local" value={calcStartInput} onChange={(event) => setCalcStartInput(event.target.value)} aria-label="Beräkna från" /></label>
                  <label><span>Till</span><input type="datetime-local" value={calcEndInput} onChange={(event) => setCalcEndInput(event.target.value)} aria-label="Beräkna till" /></label>
                  <label><span>Taxa</span>
                    <select value={calcTariff} onChange={(event) => setCalcTariff(Number(event.target.value) as TariffId)} aria-label="Välj taxa för kalkylatorn">
                      {([1, 2, 3, 4, 5] as TariffId[]).map((tariff) => (
                        <option key={tariff} value={tariff}>Taxa {tariff}</option>
                      ))}
                    </select>
                  </label>
                </div>
                {feeCalculation.error ? (
                  <p className="calculator-error">{feeCalculation.error}</p>
                ) : feeCalculation.calculation ? (
                  <>
                    <p className="calculator-total">Beräknad avgift <strong>{formatFeeAmount(feeCalculation.calculation.total)}</strong></p>
                    <ul className="calculator-segments">
                      {feeCalculation.calculation.segments.map((segment, index) => (
                        <li key={`${segment.start.getTime()}-${index}`}>
                          <span>
                            <b>{`${segment.start.toLocaleDateString(LOCALE, { weekday: "short", day: "numeric", month: "short" })} ${formatClock(segment.start)}–${formatClock(segment.end)}`}</b>
                          </span>
                          <strong>
                            {segment.amount === 0 ? "Gratis" : `Taxa ${calcTariff} · ${segment.amount} kr/tim`}
                            {segment.cost > 0 ? ` · ${formatFeeAmount(segment.cost)}` : ""}
                          </strong>
                        </li>
                      ))}
                    </ul>
                    {feeCalculation.calculation.capped ? (
                      <p className="calculator-error">Intervallet kapades till {MAX_FEE_CALCULATION_DAYS} dagar.</p>
                    ) : null}
                  </>
                ) : null}
                <small className="calculator-note">{isEnglish
                  ? `Calculated per calendar day with exact tariff boundaries (weekday, Saturday, Sunday and public holiday). Tariff ${calcTariff} is used and follows the choice in the tariff panel. Signs on site always apply.`
                  : `Beräknas exakt per kalenderdag och skiftande taxegränser (vardag, lördag, söndag och helgdag). Taxa ${calcTariff} används och följer valet i taxepanelen. Skyltning på plats gäller alltid.`}</small>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
        </div>

        <button type="button" className="list-toggle" onClick={() => setPanelOpen((open) => !open)} aria-expanded={panelOpen}>
          <ListFilter size={15} /> <span>{isEnglish ? (panelOpen ? "Hide parking list" : "Show parking list") : (panelOpen ? "Dölj parkeringslistan" : "Visa parkeringslistan")}</span>
          {panelOpen ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
        </button>

        <div className="panel-body">
          {searchFocused && !query ? (
            <div
              className="search-suggestions"
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  setSearchFocused(false);
                  const input = searchFormRef.current?.querySelector<HTMLInputElement>("input");
                  if (input) {
                    skipNextSearchFocusRef.current = true;
                    input.focus();
                  }
                }
              }}
              onBlur={(event) => {
                const next = event.relatedTarget;
                if (next instanceof Node && event.currentTarget.contains(next)) return;
                if (next instanceof HTMLElement && searchFormRef.current?.contains(next)) return;
                setSearchFocused(false);
              }}
            >
              <div className="suggestions-header">{isEnglish ? "Quick searches & help" : "Snabbsökningar & hjälp"}</div>
              <p className="suggestions-help">{isEnglish ? "Type an address (e.g. Drottninggatan 33), district or tariff (e.g. Tariff 1), or choose a shortcut below." : "Skriv en adress (t.ex. Drottninggatan 33), stadsdel eller taxa (t.ex. Taxa 1), eller välj ett snabbval nedan."}</p>
              <button type="button" onClick={() => { locateUser(); setSearchFocused(false); }} className="suggestion-item">
                <LocateFixed size={16} className="text-blue" />
                <span>{isEnglish ? "Nearest parking from my location" : "Närmsta parkering från min position"}</span>
              </button>
              <button type="button" onClick={() => { selectCategory("free"); setResultSort("free"); setSearchFocused(false); }} className="suggestion-item">
                <span className="dot free"></span>
                <span>{isEnglish ? "Free now & no fee" : "Gratis nu & avgiftsfritt"}</span>
              </button>
              <button type="button" onClick={() => { selectCategory("all"); setResultSort("price"); setSearchFocused(false); }} className="suggestion-item">
                <Wallet size={16} className="text-blue" />
                <span>{isEnglish ? "Cheapest nearby right now" : "Billigast i närheten just nu"}</span>
              </button>
              <button type="button" onClick={() => { setServiceTonightOnly(true); setPanelOpen(true); setSearchFocused(false); }} className="suggestion-item">
                <Clock3 size={16} className="text-gray" />
                <span>{isEnglish ? "Street cleaning soon (streets cleaned within 24 h)" : "Städtid snart (gator med städning inom 24 tim)"}</span>
              </button>
              <button type="button" onClick={() => { selectCategory("garage"); setSearchFocused(false); }} className="suggestion-item">
                <Warehouse size={16} className="text-gray" />
                <span>{isEnglish ? "Parking garages" : "Parkeringsgarage & P-hus"}</span>
              </button>
              <button type="button" onClick={() => { selectCategory("street"); setSearchFocused(false); }} className="suggestion-item">
                <Route size={16} className="text-gray" />
                <span>{isEnglish ? "Street parking" : "Gatuparkering"}</span>
              </button>
              <button type="button" onClick={() => { selectCategory("disabled"); setSearchFocused(false); }} className="suggestion-item">
                <ParkingCircle size={16} className="text-blue" />
                <span>{isEnglish ? "Parking for disabled" : "Parkering för rörelsehindrade"}</span>
              </button>
              <button type="button" onClick={() => { selectCategory("ev"); setSearchFocused(false); }} className="suggestion-item">
                <Zap size={16} className="text-blue" />
                <span>{isEnglish ? "Charging stations (EV)" : "Laddplatser (elbil)"}</span>
              </button>
              <button type="button" onClick={() => { selectCategory("mc"); setSearchFocused(false); }} className="suggestion-item">
                <Bike size={16} className="text-gray" />
                <span>{isEnglish ? "Motorcycle parking" : "MC-parkering"}</span>
              </button>
              
              <div className="suggestions-header">{isEnglish ? "Search by tariff" : "Sök efter taxa"}</div>
              <div className="suggestion-tariff-grid">
                {([1, 2, 3, 4, 5] as TariffId[]).map((t) => (
                  <button key={t} type="button" onClick={() => { selectCategory(t, true); setSearchFocused(false); }} className="suggestion-tariff-btn" style={{ "--t-color": TARIFFS[t].color } as React.CSSProperties}>
                    <span className="tariff-badge">{t}</span>
                    <span>Taxa {t}</span>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <>
              {searchLocations.length > 0 ? (
                <div className="location-results">
                  <div className="results-heading"><span>{isEnglish ? "Addresses in Stockholm" : "Adresser i Stockholm"}</span><small>{isEnglish ? "Choose place" : "Välj plats"}</small></div>
                  {searchLocations.map((location, index) => (
                    <motion.button
                      key={`${location.lat}-${location.lng}`}
                      type="button"
                      initial={{ opacity: 0, y: 8 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ delay: index * 0.04 }}
                      onClick={() => chooseSearchLocation(location)}
                    >
                      <MapPin size={18} />
                      <span><strong>{location.name.split(",")[0]}</strong><small>{location.name.split(",").slice(1, 4).join(",")}</small></span>
                      <Navigation size={16} />
                    </motion.button>
                  ))}
                  <small className="osm-credit">{isEnglish ? "Address search: OpenStreetMap Nominatim" : "Adressökning: OpenStreetMap Nominatim"}</small>
                </div>
              ) : null}
              {searching && query.trim().length > 0 && searchLocations.length === 0 ? (
                <div className="address-searching" role="status">
                  <RefreshCw className="spin" size={15} /> {isEnglish ? "Searching addresses..." : "Söker adresser..."}
                </div>
              ) : null}
              <div className={`parking-results${bootLoading ? " is-booting" : ""}${searchLocations.length > 0 && searchMatches.length === 0 ? " has-address-suggestions" : ""}`}>
              {bootLoading ? (
                <div className="boot-loading" role="status" aria-live="polite">
                  <RefreshCw className="spin" size={24} />
                  <strong>{isEnglish ? "Loading parking places…" : "Laddar parkeringsplatser…"}</strong>
                  <small>{isEnglish ? "Loading garages, street parking, charging and motorcycle parking." : "Hämtar garage, gatuparkering, laddning och MC-parkering."}</small>
                </div>
              ) : null}
              <div className="results-heading">
                <span>{resultsHeadingText}</span>
                <button type="button" className="share-view-btn" onClick={() => void shareCurrentViewOrPlace(null)} title={isEnglish ? "Share this selection" : "Dela detta urval"} aria-label={isEnglish ? "Share current selection" : "Dela aktuellt urval"}>
                  <Share2 size={14} /> {isEnglish ? "Share view" : "Dela vy"}
                </button>
              </div>
              <div className="results-counter-bar">
                {isBusyLoading ? (
                  <span aria-live="polite">{isEnglish ? "Loading places…" : "Laddar platser…"}</span>
                ) : (
                  <>
                    <span>
                      {isEnglish
                        ? <><strong>{sortedResults.length}</strong> {sortedResults.length === 1 ? "place" : "places"}{visibleMapCount >= 0 && visibleMapCount < sortedResults.length ? " in total" : ""}</>
                        : <><strong>{sortedResults.length}</strong> {sortedResults.length === 1 ? "plats" : "platser"}{visibleMapCount >= 0 && visibleMapCount < sortedResults.length ? " totalt" : ""}</>}
                    </span>
                    {!isBusyLoading && mapSettled && sortedResults.length > 0 && visibleMapCount >= 0 && visibleMapCount < sortedResults.length ? (
                      <small className="map-view-count-note">
                        {isEnglish
                          ? `${visibleMapCount} of ${sortedResults.length} visible in map view (zoom out to see all)`
                          : `${visibleMapCount} av ${sortedResults.length} syns i kartvyn (zooma ut för alla)`}
                      </small>
                    ) : null}
                  </>
                )}
              </div>
              {serviceTonightOnly ? (
                <p className="cleaning-notice" role="note">
                  {isEnglish
                    ? "Street cleaning soon shows streets where the car may need to be moved within 24 hours."
                    : "Städtid snart visar gator där bilen kan behöva flyttas inom 24 timmar."}
                </p>
              ) : null}

              {category === "ev" ? (
                <div className="ev-advanced" aria-label={isEnglish ? "Advanced EV filters" : "Avancerat elbilfilter"}>
                  <label><span>{isEnglish ? "Min power" : "Min effekt"}</span>
                    <select value={evMinPower} onChange={(event) => { clearNotice(); setEvMinPower(Number(event.target.value)); }} aria-label={isEnglish ? "Filter by minimum charging power" : "Filtrera på minsta laddeffekt"}>
                      <option value={0}>{isEnglish ? "All powers" : "Alla effekter"}</option>
                      <option value={11}>{isEnglish ? "at least 11 kW" : "minst 11 kW"}</option>
                      <option value={22}>{isEnglish ? "at least 22 kW" : "minst 22 kW"}</option>
                      <option value={50}>{isEnglish ? "Fast charger, at least 50 kW" : "Snabbladdare, minst 50 kW"}</option>
                      <option value={150}>{isEnglish ? "at least 150 kW" : "minst 150 kW"}</option>
                    </select>
                  </label>
                  <label><span>{isEnglish ? "Connector" : "Kontakt"}</span>
                    <select value={evConnector} onChange={(event) => { clearNotice(); setEvConnector(event.target.value as EvConnectorFilter); }} aria-label={isEnglish ? "Filter by connector type" : "Filtrera på laddkontakt"}>
                      <option value="all">{isEnglish ? "All connectors" : "Alla kontakter"}</option>
                      <option value="type2">Type 2</option>
                      <option value="ccs">CCS</option>
                      <option value="chademo">CHAdeMO</option>
                      <option value="tesla">Tesla</option>
                    </select>
                  </label>
                  {evOperatorsList.length > 0 ? (
                    <label><span>{isEnglish ? "Operator" : "Operatör"}</span>
                      <select value={evOperator} onChange={(event) => { clearNotice(); setEvOperator(event.target.value); }} aria-label={isEnglish ? "Filter by charging operator" : "Filtrera på laddoperatör"}>
                        <option value="all">{isEnglish ? "All operators" : "Alla operatörer"}</option>
                        {evOperatorsList.map((op) => (
                          <option key={op} value={op}>{op}</option>
                        ))}
                      </select>
                    </label>
                  ) : null}
                  <label className="ev-free-toggle">
                    <input type="checkbox" checked={evFreeOnly} onChange={(e) => { clearNotice(); setEvFreeOnly(e.target.checked); }} />
                    <span>{isEnglish ? "Free charging (also included in parking fee)" : "Gratis laddning (även ingår i p-avgift)"}</span>
                  </label>
                </div>
              ) : null}
              <div className="results-sort" role="group" aria-label={isEnglish ? "Sort the parking list" : "Sortera parkeringslistan"}>
                {sortOptions.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    className={resultSort === option.value ? "active" : ""}
                    aria-pressed={resultSort === option.value}
                    onClick={() => { clearNotice(); setResultSort(option.value); }}
                  >
                    {isEnglish
                      ? ({ distance: "Nearest", price: "Cheapest", free: "Free now", power: "Strongest" } as Record<string, string>)[option.value] ?? option.label
                      : option.label}
                  </button>
                ))}
              </div>
              {category === "ev" && resultSort === "price" ? (
                <p className="sort-ref-hint">{isEnglish ? "Cheapest sorts by charging price: free first, included in parking fee next, then known price, unknown last." : "Billigast sorterar efter laddpris: gratis först, ingår i p-avgift, sedan känt pris och okänt sist."}</p>
              ) : category !== "ev" && resultSort === "price" ? (
                <p className="sort-ref-hint">{isEnglish ? "Sorts free first, then SEK/h, then evening/night/24 h rates, and unknown last (units are not mixed)." : "Sorterar gratis först, sedan kr/tim, därefter kvälls-/natt-/dygnstaxa och okänt sist (enheter blandas inte)."}</p>
              ) : resultSort === "free" ? (
                <p className="sort-ref-hint">{isEnglish ? "Showing only places that are free right now." : "Visar endast platser som är gratis just nu."}</p>
              ) : resultSort === "distance" && !userPosition && !searchPosition ? (
                <p className="sort-ref-hint">{isEnglish ? "Sorted from the map centre (location access is off)." : "Sorterar från kartans mitt (platsåtkomst är inte aktiverad)."}</p>
              ) : null}

              <div className="result-list" ref={resultListRef}>
                {visibleResults.map(({ place, distance }, index) => {
                  const copy = placeListCopy(place);
                  const priceNow = resolvePriceNow(place, new Date(clock));
                  const evList = category === "ev" && hasEvCharging(place);
                  const parkingLabel = isEnglish ? priceNow.labelEn : priceNow.labelSv;
                  const evPriceLabel = isEnglish ? priceNow.evPriceEn : priceNow.evPriceSv;
                  const mainPriceLabel = evList && evPriceLabel ? evPriceLabel : parkingLabel;
                  const isEvPriceFree = evList ? Boolean(priceNow.evPriceFree) : false;
                  const isEvPriceUnknown = evList ? !priceNow.evPriceKnown : false;
                  const isFree = isEvPriceUnknown ? false : evList ? isEvPriceFree : (priceNow.status === "free_verified" || priceNow.status === "free_unverified");
                  const isUncertainFree = evList ? false : priceNow.status === "free_unverified";
                  const serviceOccurrence = serviceTonightByPlace?.get(place.id);
                  const evKw = evMaxPower(place);
                  const evConnectorsCount = totalConnectorCount(place.evConnections);
                  const evMetaParts: string[] = [];
                  if (hasEvCharging(place)) {
                    if (evConnectorsCount > 0) evMetaParts.push(isEnglish ? `${evConnectorsCount} connectors` : `${evConnectorsCount} uttag`);
                    if (evKw > 0) evMetaParts.push(formatKw(evKw, isEnglish));
                    const types = Array.from(new Set((place.evConnections ?? []).map((c) => localizeEvType(c.type, isEnglish))))
                      .filter((t) => !/^okänt uttag$|^unknown connector$/i.test(t))
                      .slice(0, 2);
                    if (types.length > 0) evMetaParts.push(types.join(", "));
                    if (place.operator) evMetaParts.push(place.operator);
                    const statusText = place.evStatusText
                      ?? place.evConnections?.find((c) => c.status && c.status !== "Status okänd")?.status;
                    if (statusText && statusText !== "Status okänd") evMetaParts.push(localizeEvStatus(statusText, isEnglish));
                  }
                  const showParkingSecondary = evList && parkingLabel !== mainPriceLabel
                    && (priceNow.status === "paid" || priceNow.status === "free_verified" || /\d/.test(parkingLabel));
                  return (
                  <motion.button
                    type="button"
                    key={place.id}
                    className={`parking-result ${selectedParking?.id === place.id ? "selected" : ""}`}
                    onClick={() => showParking(place)}
                    initial={{ opacity: 0, x: -10 }}
                    animate={{ opacity: 1, x: 0 }}
                    transition={{ duration: 0.22, delay: Math.min(index * 0.025, 0.18) }}
                  >
                    <span className="result-icon" style={{ "--place-color": placeColor(place) } as React.CSSProperties}>
                      {category === "ev" || hasEvCharging(place) ? <Zap size={17} /> : place.kind === "garage" ? <Building2 size={17} /> : place.kind === "street" && (place.disabledSpaces ?? 0) > 0 ? <Accessibility size={17} /> : place.kind === "street" && (place.mcSpaces ?? 0) > 0 ? <Bike size={17} /> : <ParkingCircle size={19} />}
                    </span>
                    <span className="result-copy">
                      <strong>{copy.heading}</strong>
                      <small>{copy.detail}</small>
                      {hasEvCharging(place) ? (
                        <small className="ev-row-meta">
                          {evMetaParts.join(" · ")}
                        </small>
                      ) : null}
                      <span>
                        <b className={isUncertainFree ? "free-uncertain" : isEvPriceUnknown ? "unknown-price" : isFree ? "free" : priceNow.status === "unknown" ? "unknown-price" : ""}>
                          {mainPriceLabel}
                        </b>
                        <i>{placeKindLabel(place, isEnglish)}</i>
                        {serviceOccurrence ? <em className="service-warning">⚠ {formatServiceOccurrence(serviceOccurrence, new Date(clock))}</em> : null}
                      </span>
                      {showParkingSecondary ? (
                        <small className="ev-parking-price">
                          {isEnglish ? `Parking: ${parkingLabel}` : `Parkering: ${parkingLabel}`}
                        </small>
                      ) : null}
                    </span>
                    <span className="result-distance">{formatDistance(distance, isEnglish)}<Navigation size={14} /></span>
                  </motion.button>
                  );
                })}
                {hiddenResultCount > 0 && (
                  <button
                    type="button"
                    className="show-more-results"
                    onClick={() => setResultWindow({ key: resultKey, limit: resultLimit + RESULTS_PAGE_SIZE })}
                  >
                    <ChevronDown size={15} /> {isEnglish ? `Show more · ${visibleResults.length} of ${sortedResults.length}` : `Visa fler · ${visibleResults.length} av ${sortedResults.length}`}
                  </button>
                )}
                {visibleResults.length === 0 && !searching && searchLocations.length === 0 && (() => {
                  const trimmedQuery = query.trim();
                  const queryScopeIsArea = Boolean(areaScope && limitToArea);
                  const filterSummary = activeFilterSummary(filterCriteria, isEnglish);
                  const filterSummaryNoArea = activeFilterSummary({ ...filterCriteria, areaScope: null, limitToArea: false }, isEnglish);
                  if (didYouMeanSuggestion) {
                    return (
                      <div className="empty-results">
                        <Search size={25} />
                        <strong>{isEnglish ? `No results for "${trimmedQuery}"` : `Inga träffar för "${trimmedQuery}"`}</strong>
                        <span>{isEnglish ? `Did you mean ${didYouMeanSuggestion}? Choose the suggestion above.` : `Menade du ${didYouMeanSuggestion}? Välj förslaget ovan.`}</span>
                      </div>
                    );
                  }
                  if (trimmedQuery && queryWithoutFiltersExists) {
                    return (
                      <div className="empty-results">
                        <Search size={25} />
                        <strong>{isEnglish ? "No matches with the active filters" : "Inga träffar med valda filter"}</strong>
                        <span>{isEnglish
                          ? `${trimmedQuery} exists ${queryScopeIsArea ? "in the area" : "in Stockholm"}, but no parking matches the active filters (${filterSummary}). Clear the filters or try another area.`
                          : `${trimmedQuery} finns ${queryScopeIsArea ? "i området" : "i Stockholm"}, men ingen parkering matchar de aktiva filtren (${filterSummary}). Rensa filtren eller prova ett annat område.`}</span>
                      </div>
                    );
                  }
                  if (!trimmedQuery && areaScope && areaHasUnfilteredPlaces) {
                    return (
                      <div className="empty-results">
                        <Search size={25} />
                        <strong>{isEnglish ? "No matches with the active filters" : "Inga träffar med valda filter"}</strong>
                        <span>{isEnglish
                          ? `${areaScope.label} exists in the area, but no parking matches the active filters (${filterSummaryNoArea}). Clear the filters or try a wider area.`
                          : `${areaScope.label} finns i området, men ingen parkering matchar de aktiva filtren (${filterSummaryNoArea}). Rensa filtren eller prova ett större område.`}</span>
                      </div>
                    );
                  }
                  return (
                    <div className="empty-results">
                      <Search size={25} />
                      <strong>{isEnglish ? "No parking matches" : "Ingen parkering matchar"}</strong>
                      <span>{trimmedQuery
                        ? (isEnglish
                            ? `No parking or address matches "${trimmedQuery}". Check the spelling or try an area in Stockholm.`
                            : `Ingen parkering eller adress matchar "${trimmedQuery}". Kontrollera stavningen eller prova ett område i Stockholm.`)
                        : emptyFilterExplanation(filterCriteria, isEnglish)}</span>
                    </div>
                  );
                })()}
              </div>
            </div>
            </>
          )}

        </div>

        <div className="panel-foot">
          <CircleAlert size={14} />
          <span>{isEnglish ? "Signs on site always apply." : "Skyltning på plats gäller alltid."}</span>
          <button type="button" onClick={() => { clearNotice(); setInfoOpen(true); }}>{isEnglish ? "More info" : "Mer info"}</button>
        </div>
      </section>

      {/* Pilen som tar tillbaka sökpanelen när den har glidit upp. Bara synlig på mobil. */}
      <button
        type="button"
        className={`panel-reveal ${panelCollapsed ? "is-visible" : ""}`}
        onClick={() => setPanelCollapsed(false)}
        aria-label="Visa sökpanelen"
        title="Visa sökpanelen"
        tabIndex={panelCollapsed ? 0 : -1}
      >
        <ChevronDown size={17} />
        <span>{lang === "en" ? "Search parking" : "Sök parkering"}</span>
      </button>

      <div className="map-top-actions" aria-label="Snabbåtgärder">
        <button type="button" onClick={() => { if (panelCollapsed) { setPanelCollapsed(false); setPanelOpen(true); return; } setPanelOpen((open) => !open); }} className="list-button" aria-label={panelOpen ? "Dölj parkeringslistan" : "Visa parkeringslistan"} aria-pressed={panelOpen} title={panelOpen ? "Dölj lista" : "Visa parkeringar"} data-mobile-label={panelOpen ? "Karta" : "Lista"}>
          <ListFilter size={18} /> <span>{panelOpen ? "Dölj lista" : "Visa parkeringar"}</span>
        </button>
        <button type="button" onClick={() => void loadCurrentMapView()} className="fetch-view-button" disabled={isBusyLoading || !online} aria-label={areaLoading ? "Hämtar parkeringar i aktuell kartvy" : "Hämta parkeringar i aktuell kartvy"} title="Hämta platser i kartvyn" data-mobile-label={areaLoading ? "Hämtar" : "Kartvy"}>
          {areaLoading ? <RefreshCw className="spin" size={17} /> : <Search size={17} />} <span>{areaLoading ? "Hämtar..." : "Hämta kartvy"}</span>
        </button>
        <button type="button" onClick={saveOffline} className={offlineReady ? "offline-saved" : ""} aria-label="Spara offline-karta och data" title="Spara offline">
          <Download size={17} /> <span>{offlineProgress ? "Laddar ner..." : offlineReady ? "Offline redo" : "Spara offline"}</span>
        </button>
        <button type="button" className="utility-control favorites-control" onClick={() => { clearNotice(); setFavoritesOpen(true); }} aria-label={`Favoriter, ${favorites.length} sparade`} title="Favoriter" data-mobile-label="Favoriter">
          <Heart size={17} fill={favorites.length ? "currentColor" : "none"} /> <span>Favoriter{favorites.length ? ` (${favorites.length})` : ""}</span>
        </button>
        <button type="button" className={`utility-control parked-control ${parkedCar ? "has-saved-car" : ""}`} onClick={() => parkedCar ? openParkedCar(false) : openParkedCar(true)} aria-label={parkedCar ? "Visa min parkerade bil" : "Spara var jag parkerade"} title={parkedCar ? "Min parkerade bil" : "Var parkerade jag?"} data-mobile-label={parkedCar ? "Min bil" : "Spara bil"}>
          <CarFront size={17} /> <span>{parkedCar ? "Min bil" : "Spara bil"}</span>
        </button>
        <button type="button" className="utility-control profile-control" onClick={() => { clearNotice(); setVehicleProfileDraft(vehicleProfile); setVehicleRegDraft(vehicleReg); setVehicleProfileOpen(true); }} aria-label={`Fordonsprofil, ${VEHICLE_PROFILES[vehicleProfile].label}`} title="Fordonsprofil" data-mobile-label="Profil">
          <Settings2 size={17} /> <span>{VEHICLE_PROFILES[vehicleProfile].label}</span>
        </button>
        <button type="button" onClick={() => { clearNotice(); setInfoOpen(true); }} aria-label="Information"><Info size={18} /></button>
      </div>

      {mapViewDirty ? (
        <button
          type="button"
          className="map-dirty-banner"
          onClick={() => void loadCurrentMapView()}
          disabled={areaLoading || !online}
        >
          <RefreshCw size={14} className={areaLoading ? "spin" : ""} />
          <span>{isEnglish ? "The map view has changed – tap Load this map area" : "Kartvyn har ändrats – tryck Hämta kartvy"}</span>
        </button>
      ) : null}

      <div className={`map-legend-wrap${legendOpen ? " is-open" : ""}${filtersOpen ? " is-covered" : ""}`}>
        <button
          type="button"
          className="map-legend-toggle"
          onClick={() => setLegendOpen((open) => !open)}
          aria-expanded={legendOpen}
          aria-label={isEnglish ? "Show or hide legend" : "Visa eller dölj teckenförklaring"}
          title={isEnglish ? "Legend" : "Teckenförklaring"}
        >
          <Info size={17} />
        </button>
        {legendOpen ? (
          <div className="map-legend-card" role="region" aria-label={isEnglish ? "Legend" : "Teckenförklaring"}>
            <div className="legend-row"><span className="legend-badge legend-badge-tariff" style={{ background: "linear-gradient(135deg,#3e9f9a,#ce4588,#4e8fc4,#805a97,#d3725f)" }}>P</span> {isEnglish ? "Street parking (colour = tariff zone)" : "Gatuparkering (färg = taxeområde)"}</div>
            <div className="legend-row"><span className="legend-badge" style={{ background: "#172536" }}>G</span> {isEnglish ? "Garage" : "Garage"}</div>
            <div className="legend-row"><span className="legend-badge" style={{ background: "#7c3aed" }}>E</span> {isEnglish ? "EV charging" : "Elbilsladdning"}</div>
            <div className="legend-row"><span className="legend-badge" style={{ background: "#2563eb" }}>H</span> {isEnglish ? "Accessible (disabled permit)" : "Rörelsehindrad (PRH)"}</div>
            <div className="legend-row"><span className="legend-badge" style={{ background: "#d97706" }}>M</span> {isEnglish ? "Motorcycle parking" : "MC-parkering"}</div>
            <div className="legend-row legend-cluster-row"><span className="legend-badge legend-cluster-badge">2</span> {isEnglish ? "Grouped places – tap to zoom in" : "Grupperade platser – tryck för att zooma in"}</div>
            <div className="legend-tariffs">
              {([1, 2, 3, 4, 5] as TariffId[]).map((t) => (
                <span key={t}><i style={{ background: TARIFFS[t].color }} />{isEnglish ? `Tariff ${t}` : `Taxa ${t}`}</span>
              ))}
              <span><i style={{ background: "#16a36f" }} />{isEnglish ? "Free" : "Gratis"}</span>
            </div>
          </div>
        ) : null}
      </div>

      <div className={`map-controls${routeInfo?.tracking ? " is-driving" : ""}`} aria-label="Kartkontroller">
        <button type="button" onClick={() => mapRef.current?.zoomIn()} aria-label="Zooma in"><ZoomIn size={20} /></button>
        <button type="button" onClick={() => mapRef.current?.zoomOut()} aria-label="Zooma ut"><ZoomOut size={20} /></button>
        <button type="button" className={locating ? "locating" : ""} onClick={locateUser} aria-label="Hitta min position">
          {locating ? <RefreshCw className="spin" size={20} /> : <LocateFixed size={20} />}
        </button>
      </div>

      <AnimatePresence>
        {selectedParking && (
          <motion.aside
            className="place-sheet"
            initial={{ opacity: 0, y: 35, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 25, scale: 0.98 }}
            transition={{ type: "spring", stiffness: 330, damping: 30 }}
          >
            <button className="sheet-close" type="button" onClick={() => setSelectedParking(null)} aria-label="Stäng"><X size={18} /></button>
            <div className="place-title">
              <span style={{ "--place-color": placeColor(selectedParking) } as React.CSSProperties}>
                {hasEvCharging(selectedParking) ? <Zap size={21} /> : selectedParking.kind === "street" && (selectedParking.disabledSpaces ?? 0) > 0 ? <Accessibility size={21} /> : selectedParking.kind === "street" && (selectedParking.mcSpaces ?? 0) > 0 ? <Bike size={21} /> : selectedParking.kind === "garage" ? <Warehouse size={21} /> : <ParkingCircle size={23} />}
              </span>
              <div>
                <small>{placeKindLabel(selectedParking, isEnglish)}</small>
                <h2>{selectedParkingCopy?.heading}</h2>
                <p>{selectedParkingCopy?.detail}</p>
                <span className="place-tariff" style={{ background: placeColor(selectedParking) }}>
                  {selectedPriceNow ? (isEnglish ? selectedPriceNow.labelEn : selectedPriceNow.labelSv) : (isEnglish ? "Price unknown" : "Pris okänt")}
                </span>
              </div>
            </div>
            <div className="place-facts">
              <div className="place-fact">
                <small>{isEnglish ? "Price now" : "Pris just nu"}</small>
                <strong>{selectedPriceNow ? (isEnglish ? selectedPriceNow.labelEn : selectedPriceNow.labelSv) : (isEnglish ? "Price unknown" : "Pris okänt")}</strong>
              </div>
              <div className="place-fact">
                <small>{isEnglish ? distanceRef.labelEn : distanceRef.labelSv}</small>
                <strong>{formatDistance(distanceFromReferenceKm(distanceRef, [selectedParking.lat, selectedParking.lng]), isEnglish)}</strong>
              </div>
              {selectedParking.spaces ? <div className="place-fact"><small>{isEnglish ? "Capacity" : "Kapacitet"}</small><strong>{isEnglish ? `${selectedParking.spaces} spaces` : `${selectedParking.spaces} platser`}</strong></div> : null}
              {selectedParking.availableSpaces !== undefined ? (
                <div className="place-fact"><small>{isEnglish ? "Available spaces" : "Lediga platser"}</small><strong>{selectedParking.availableSpaces}</strong></div>
              ) : null}
              {selectedParking.zoneCode ? <div className="place-fact"><small>{selectedParking.source === "api" ? (isEnglish ? "Facility no." : "Anläggningsnr") : (isEnglish ? "Zone code" : "Zonkod")}</small><strong>{selectedParking.zoneCode}</strong></div> : null}
              {selectedParking.maxMinutes ? <div className="place-fact"><small>{isEnglish ? "Max time" : "Maxtid"}</small><strong>{formatDuration(selectedParking.maxMinutes * 60_000)}</strong></div> : null}
              {selectedParking.maxHeightM ? <div className="place-fact"><small>{isEnglish ? "Clearance" : "Fri höjd"}</small><strong>{selectedParking.maxHeightM} m</strong></div> : null}
              {(selectedParking.disabledSpaces ?? 0) > 0 ? <div className="place-fact"><small>{isEnglish ? "Accessible" : "Rörelsehindrad"}</small><strong>{isEnglish ? `${selectedParking.disabledSpaces} ${selectedParking.disabledSpaces !== 1 ? "spaces" : "space"}` : `${selectedParking.disabledSpaces} ${selectedParking.disabledSpaces !== 1 ? "platser" : "plats"}`}</strong></div> : null}
              {(selectedParking.mcSpaces ?? 0) > 0 ? <div className="place-fact"><small>MC</small><strong>{isEnglish ? `${selectedParking.mcSpaces} ${selectedParking.mcSpaces !== 1 ? "spaces" : "space"}` : `${selectedParking.mcSpaces} ${selectedParking.mcSpaces !== 1 ? "platser" : "plats"}`}</strong></div> : null}
              {selectedPriceNow ? (
                <div className="place-fact place-fact-wide">
                  <small>{isEnglish ? "Regular price & charging times" : "Ordinarie pris & avgiftstider"}</small>
                  <strong>{isEnglish ? selectedPriceNow.ordinaryEn : selectedPriceNow.ordinarySv}</strong>
                </div>
              ) : null}
              {hasEvCharging(selectedParking) ? (
                <div className="place-ev-details">
                  <div className="place-ev-header"><Zap size={16} /><small>{isEnglish ? "EV charging" : "Elladdning"}</small><strong>{totalConnectorCount(selectedParking.evConnections) > 0
                    ? (isEnglish ? `${totalConnectorCount(selectedParking.evConnections)} connectors` : `${totalConnectorCount(selectedParking.evConnections)} uttag`)
                    : (isEnglish ? "Outlet count not confirmed" : "Antal uttag ej bekräftat")}{evMaxPower(selectedParking) > 0 ? (isEnglish ? ` · up to ${formatKw(evMaxPower(selectedParking), true)}` : ` · upp till ${formatKw(evMaxPower(selectedParking), false)}`) : (isEnglish ? " · power unknown" : " · effekt okänt")}</strong></div>
                  <div className="place-fact place-fact-wide">
                    <small>{isEnglish ? "Charging price" : "Laddpris"}</small>
                    <strong>{selectedPriceNow
                      ? (isEnglish
                          ? (selectedPriceNow.evPriceKnown ? selectedPriceNow.evPriceEn : "Charging price unknown")
                          : (selectedPriceNow.evPriceKnown ? selectedPriceNow.evPriceSv : "Laddpris okänt"))
                      : (isEnglish ? "Charging price unknown" : "Laddpris okänt")}</strong>
                  </div>
                  {selectedParking.evConnections?.map((c, i) => (
                    <div key={i} className="place-ev-conn">
                      <span className="ev-qty">{c.quantityUnknown ? (isEnglish ? "Count unknown" : "Antal okänt") : `${c.quantity} ×`}</span>
                      <span className="ev-status">{localizeEvStatus(c.status, isEnglish)}</span>
                      <span className="ev-type">{localizeEvType(c.type, isEnglish)}</span>
                      <span className="ev-power">{c.powerKW > 0 ? formatKw(c.powerKW, isEnglish) : (isEnglish ? "Power unknown" : "Effekt okänt")}</span>
                      {c.currentType && <span className="ev-current">{c.currentType}</span>}
                      {c.amps > 0 && c.voltage > 0 && <span className="ev-av">{c.amps} A {c.voltage} V</span>}
                    </div>
                  ))}
                  {!selectedParking.evConnections?.length ? <span className="place-ev-missing">{isEnglish ? "Connector type, count and power are missing in the source" : "Uttagstyp, antal och effekt saknas i källan"} ({selectedParking.sourceLabel ?? sourceDisplayLabel(selectedParking.source)}).</span> : null}
                  {!selectedParking.evStatusText && !selectedParking.evConnections?.some((c) => c.status && c.status !== "Status okänd") ? (
                    <span className="place-ev-missing">{isEnglish ? "Availability status unknown in the source." : "Tillgänglighetsstatus okänd i källan."}</span>
                  ) : null}
                  {selectedEvOperator || selectedParking.operator ? (
                    <div className="place-ev-operator">
                      <small>{isEnglish ? "Operator" : "Operatör"}</small>
                      <strong>{selectedEvOperator?.label ?? selectedParking.operator}</strong>
                      {selectedEvOperator ? (
                        <div className="operator-actions">
                          <button type="button" onClick={() => openExternalUrl(selectedEvOperator.site)}><ExternalLink size={15} /> {isEnglish ? "Operator map" : "Operatörens karta"}</button>
                          <button type="button" onClick={() => openExternalUrl(isIosDevice() ? selectedEvOperator.ios : selectedEvOperator.android)}><ExternalLink size={15} /> {isIosDevice() ? "App Store" : "Google Play"}</button>
                        </div>
                      ) : null}
                      <span>{isEnglish ? "The operator handles charging and payment. Parking rules may be separate." : "Operatören sköter laddning och betalning. Parkeringsregler kan vara separata."}</span>
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
            {selectedParking.priceConflict ? (
              <p className="price-conflict-note" role="note">
                {isEnglish
                  ? `Sources disagree about the price (${selectedParking.priceConflict.winnerPrice} / ${selectedParking.priceConflict.otherSources.map((entry) => entry.price).join(", ")}). ${selectedPriceNow?.priceUncertain ? "The price is shown as uncertain, never as free" : `Showing ${selectedParking.priceConflict.winnerPrice}`} – check the sign on site.`
                  : `Källor anger olika pris (${selectedParking.priceConflict.winnerPrice} / ${selectedParking.priceConflict.otherSources.map((entry) => entry.price).join(", ")}). ${selectedPriceNow?.priceUncertain ? "Priset visas som osäkert, aldrig som gratis" : `Visar ${selectedParking.priceConflict.winnerPrice}`} – kontrollera skylten på plats.`}
              </p>
            ) : null}
            <p className="source-meta-line">
              {`${isEnglish ? "Source" : "Källa"}: `}<strong>{selectedParking.sourceLabel ?? sourceDisplayLabel(selectedParking.source)}</strong>
              {selectedParking.updatedAt ? ` · ${isEnglish ? "Updated" : "Uppdaterad"}: ${new Date(selectedParking.updatedAt).toLocaleDateString(LOCALE, { weekday: "short", day: "numeric", month: "short" })} ${formatClock(new Date(selectedParking.updatedAt))}` : ""}
              {selectedParking.accessRestricted ? ` · ⚠ ${selectedParking.accessReason ?? (isEnglish ? "Restricted access" : "Begränsad åtkomst")}` : ""}
            </p>
            {selectedParking.source === "api" && selectedParking.kind === "garage" ? (
              isEnglish
                ? <p className="occupancy-note"><strong>Occupancy:</strong> live available-space counts are missing in open data. The capacity above is total number of spaces.</p>
                : <p className="occupancy-note"><strong>Beläggning:</strong> antal lediga platser saknas i öppna data. Kapaciteten är garagets totala antal platser.</p>
            ) : null}
            {selectedParkingOfficialRate ? (
              <div className="rate-card">
                <CircleAlert size={17} />
                <div>
                  <small>{isEnglish ? "Rate per regulation" : "Avgift enligt föreskrift"}</small>
                  <strong>{selectedParkingOfficialRate}</strong>
                </div>
              </div>
            ) : null}
            {selectedParking.serviceText ? (
              <div className="service-day-card">
                <Clock3 size={18} />
                <div>
                  <small>{isEnglish ? "Street cleaning / service time" : "Städgata / servicetid"}</small>
                  <strong>{selectedParking.serviceText}</strong>
                  {selectedServiceOccurrence ? (
                    <span className="service-move-warning">
                      <b>{isEnglish ? "The car must be moved before cleaning starts." : "Bilen måste flyttas innan städningen börjar."}</b>
                      <span className="service-next">{` ${isEnglish ? "Next:" : "Nästa:"} ${formatServiceOccurrence(selectedServiceOccurrence, new Date(clock), isEnglish)}.`}</span>
                    </span>
                  ) : (
                    <span>{isEnglish ? "The schedule could not be interpreted automatically. It applies to the marked street section – check the exact day and time on the sign." : "Schemat kunde inte tolkas automatiskt. Gäller den markerade gatusträckan – kontrollera exakt dag och tid på skylten."}</span>
                  )}
                  <span>{isEnglish ? "The sign on site always applies." : "Kontrollera alltid vägmärket på plats."}</span>
                </div>
              </div>
            ) : null}
            {selectedResidentPermit ? (
              <div className="rate-card resident-card">
                <MapPin size={17} />
                <div>
                  <small>{isEnglish ? "Resident parking per the regulation" : "Boendeparkering enligt föreskriften"}</small>
                  <strong>{selectedResidentPermit.unavailable ? (isEnglish ? "No resident parking at this spot" : "Ingen boendeparkering på den här platsen") : (isEnglish ? `${selectedResidentPermit.monthly ?? "–"} SEK/month or ${selectedResidentPermit.daily ?? "–"} SEK/24 h` : `${selectedResidentPermit.monthly ?? "–"} kr/månad eller ${selectedResidentPermit.daily ?? "–"} kr/dygn`)}</strong>
                  <span>{isEnglish ? "Permit requirements and area are checked against the sign. The fee comes from the regulation text in the app." : "Tillståndskrav och område kontrolleras mot skyltningen. Taxan kommer från föreskriftstexten i appen."}</span>
                </div>
              </div>
            ) : null}
            {discPanelOpen ? (
              <div className="disc-card">
                <TimerIcon size={17} />
                <div>
                  <small>{isEnglish ? "Parking disc / max time" : "P-skiva / maxtid"}</small>
                  {selectedParking.maxMinutes ? (
                    <strong>{isEnglish ? `Suggested time: max ${formatDuration(selectedParking.maxMinutes * 60_000)} according to signs` : `Föreslagen tid: max ${formatDuration(selectedParking.maxMinutes * 60_000)} enligt skyltning`}</strong>
                  ) : (
                    <strong>{isEnglish ? "No maximum time registered for this place – choose your own time" : "Ingen maxtid registrerad för den här platsen – välj egen tid"}</strong>
                  )}
                  <small className="disc-rule-explain">{isEnglish ? "A parking disc shows arrival time for time-limited free parking. Fee hours control when the hourly fee applies, charging time (for EV) is the time you pay for charging, and max time is the longest allowed stay." : "P-skiva anger ankomsttid vid tidsbegränsad fri parkering. Avgiftstid styr när timtaxa tas ut, laddtid är den tid du betalar för laddning och maxtid är längsta tillåtna uppställningstid."}</small>
                  {discTimer && discTimer.placeId === selectedParking.id ? (
                    <span className="disc-active">{isEnglish ? `Parking disc running · ${discTimer.endsAt > clock ? `${formatDuration(discTimer.endsAt - clock)} left` : "time is up – move the car"}` : `P-skiva igång · ${discTimer.endsAt > clock ? `${formatDuration(discTimer.endsAt - clock)} kvar` : "tiden är ute – flytta bilen"}`}</span>
                  ) : null}
                  <div className="disc-presets" role="group" aria-label={isEnglish ? "Choose parking disc time" : "Välj P-skivetid"}>
                    {discPresetMinutes.map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        className={discMinutes === preset ? "active" : ""}
                        aria-pressed={discMinutes === preset}
                        onClick={() => setDiscMinutes(preset)}
                      >
                        {formatDuration(preset * 60_000)}
                      </button>
                    ))}
                  </div>
                  {discTimer && discTimer.placeId === selectedParking.id ? (
                    <button type="button" onClick={cancelDiscTimer}>{isEnglish ? "Cancel parking disc" : "Avbryt P-skiva"}</button>
                  ) : (
                    <button type="button" className="modal-action" onClick={startDiscTimer} disabled={discMinutes <= 0}><TimerIcon size={16} /> {discMinutes > 0 ? (isEnglish ? `Start parking disc · ${formatDuration(discMinutes * 60_000)}` : `Starta P-skiva · ${formatDuration(discMinutes * 60_000)}`) : (isEnglish ? "Choose a time first" : "Välj tid först")}</button>
                  )}
                  <span>{isEnglish ? "Always check the sign on site. The app must stay open for the notification." : "Kontrollera alltid vägmärket på plats. Appen måste vara öppen för notisen."}</span>
                  <div className="disc-card-actions">
                    {discPanelPinned ? null : (
                      <button type="button" className="disc-off" onClick={() => setDiscOpen(false)}><ChevronUp size={14} /> {isEnglish ? "Hide" : "Dölj"}</button>
                    )}
                    <button type="button" className="disc-off" onClick={() => setDiscTimerEnabled(false)}><BellOff size={14} /> {isEnglish ? "Don't show parking disc" : "Visa inte P-skiva"}</button>
                  </div>
                </div>
              </div>
            ) : discEnabled ? (
              <button type="button" className="disc-add" onClick={() => setDiscOpen(true)} aria-expanded={false}>
                <ParkingDiscIcon size={22} />
                <span>
                  <strong>{isEnglish ? "Parking disc" : "P-skiva"}</strong>
                  <small>
                    {selectedParking.maxMinutes
                      ? (isEnglish ? `Max ${formatDuration(selectedParking.maxMinutes * 60_000)} per signs · add a reminder` : `Maxtid ${formatDuration(selectedParking.maxMinutes * 60_000)} enligt skyltning · lägg till påminnelse`)
                      : (isEnglish ? "Add max time and a reminder when time runs out" : "Lägg till maxtid och påminnelse när tiden går ut")}
                  </small>
                </span>
                <ChevronDown size={17} />
              </button>
            ) : (
              <button type="button" className="disc-restore" onClick={() => setDiscTimerEnabled(true)}>
                <BellOff size={14} /> {isEnglish ? "Parking disc off · Turn on" : "P-skiva avstängd · Slå på"}
              </button>
            )}
            {selectedParkingNote ? <p className="place-note"><CircleAlert size={15} />{selectedParkingNote}</p> : null}
            {selectedParking && selectedNavigation ? (
              <PaymentCard place={selectedParking} tariff={selectedParkingTariff} openExternalUrl={openExternalUrl} english={isEnglish} />
            ) : null}
            <div className="place-actions">
              <button type="button" className="primary-action" onClick={() => void buildRoute(selectedParking)} disabled={routeLoading}>
                {routeLoading ? <RefreshCw className="spin" size={18} /> : <Navigation size={18} />} {isEnglish ? "Navigate here" : "Navigera hit"}
              </button>
            </div>
            <div className="place-utility-actions">
              <button type="button" className={isFavorite(selectedParking) ? "is-favorite" : ""} onClick={() => toggleFavorite(selectedParking)}>
                <Heart size={17} fill={isFavorite(selectedParking) ? "currentColor" : "none"} /> {isFavorite(selectedParking) ? (isEnglish ? "Saved" : "Sparad") : (isEnglish ? "Favourite" : "Favorit")}
              </button>
              <button type="button" onClick={() => openParkedCar(true)}><CarFront size={17} /> {isEnglish ? "Park here" : "Parkera här"}</button>
              <button type="button" onClick={() => void shareParking(selectedParking)}><Share2 size={17} /> {isEnglish ? "Share" : "Dela"}</button>
            </div>
          </motion.aside>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {clickedPosition && clickedPlace && !selectedZone && (
          <motion.aside
            className="place-sheet clicked-sheet"
            initial={{ opacity: 0, y: 35, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 25, scale: 0.98 }}
            transition={{ type: "spring", stiffness: 330, damping: 30 }}
          >
            <button className="sheet-close" type="button" onClick={() => setClickedPosition(null)} aria-label={isEnglish ? "Close" : "Stäng"}><X size={18} /></button>
            <div className="place-title">
              <span style={{ "--place-color": placeColor(clickedPlace) } as React.CSSProperties}>
                <MapPin size={23} />
              </span>
              <div>
                <small>{isEnglish ? "Selected map position" : "Vald kartposition"}</small>
                {clickedLoading ? (
                  <div className="loader-dots"><span></span><span></span><span></span></div>
                ) : (
                  <h2>{clickedPlace.name === "Vald kartposition" ? (isEnglish ? "Selected map position" : clickedPlace.name) : localizePlaceSubtitle(normalizeTownCase(clickedPlace.name))}</h2>
                )}
                <p>{clickedPlace.address === "Position på kartan" ? (isEnglish ? "Position on the map" : clickedPlace.address) : localizePlaceSubtitle(clickedPlace.address)}</p>
                {clickedTariff ? (
                  <button
                    type="button"
                    className="place-tariff is-button"
                    style={{ background: placeColor(clickedPlace) }}
                    onClick={() => setSelectedZone(clickedTariff)}
                    title={isEnglish ? `Show the rules for tariff ${clickedTariff}` : `Visa reglerna för taxa ${clickedTariff}`}
                  >
                    {placeTariffLabel(clickedPlace, isEnglish)} {isEnglish ? "· show rules" : "· visa regler"}
                  </button>
                ) : (
                  <span className="place-tariff" style={{ background: placeColor(clickedPlace) }}>
                    {isEnglish ? "Tariff not mapped" : "Taxa ej karterad"}
                  </span>
                )}
              </div>
            </div>
            <div className="place-facts">
              <div className="place-fact">
                <small>{isEnglish ? "Price now" : "Pris just nu"}</small>
                <strong>
                  {clickedPriceNow ? (isEnglish ? clickedPriceNow.labelEn : clickedPriceNow.labelSv) : (isEnglish ? localizePlaceSubtitle(clickedPlace.priceText) : clickedPlace.priceText)}
                </strong>
              </div>
              <div className="place-fact">
                <small>{isEnglish ? "Area tariff" : "Områdestaxa"}</small>
                <strong>{clickedPlace.tariff ? (isEnglish ? `Tariff ${clickedPlace.tariff}` : `Taxa ${clickedPlace.tariff}`) : (isEnglish ? "See signs" : "Se skyltning")}</strong>
              </div>
              <div className="place-fact">
                <small>{isEnglish ? distanceRef.labelEn : distanceRef.labelSv}</small>
                <strong>{formatDistance(distanceFromReferenceKm(distanceRef, [clickedPlace.lat, clickedPlace.lng]), isEnglish)}</strong>
              </div>
            </div>
            <p className="place-note"><CircleAlert size={15} />{clickedPlace.note}</p>
            {clickedPlace.tariff && clickedNavigation ? (
              <PaymentCard place={clickedPlace} tariff={clickedPlace.tariff} openExternalUrl={openExternalUrl} english={isEnglish} />
            ) : null}
            <div className="place-actions">
              <button type="button" className="primary-action" onClick={() => void buildRoute(clickedPlace)} disabled={routeLoading}>
                {routeLoading ? <RefreshCw className="spin" size={18} /> : <Navigation size={18} />} {isEnglish ? "Navigate here" : "Navigera hit"}
              </button>
            </div>
          </motion.aside>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {navTarget && (
          <motion.div className="modal-backdrop nav-picker-backdrop" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.18 }} onClick={() => setNavTarget(null)}>
            <motion.section className="nav-picker" role="dialog" aria-modal="true" aria-label={isEnglish ? "Choose navigation app" : "Välj navigeringsapp"} initial={{ y: 60, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: 40, opacity: 0 }} transition={{ duration: 0.18, ease: "easeOut" }} onClick={(event) => event.stopPropagation()}>
              <small>{isEnglish ? "Drive to" : "Kör till"}</small>
              <h2>{placeListCopy(navTarget).heading}</h2>
              <p>{placeListCopy(navTarget).detail}</p>
              <div className={`nav-picker-options${showApple ? " has-apple" : ""}`}>
                {showApple ? (
                  <button type="button" className="nav-apple" onClick={() => { void openNavigation("apple", navTarget.lat, navTarget.lng); setNavTarget(null); }}>
                    <span className="nav-logo nav-logo-full"><AppleMapsLogo /></span> Apple Maps
                  </button>
                ) : null}
                <button type="button" className="nav-google" onClick={() => { void openNavigation("google", navTarget.lat, navTarget.lng); setNavTarget(null); }}>
                  <span className="nav-logo"><GoogleMapsLogo /></span> Google Maps
                </button>
                <button type="button" className="nav-waze" onClick={() => { void openNavigation("waze", navTarget.lat, navTarget.lng); setNavTarget(null); }}>
                  <span className="nav-logo nav-logo-full"><WazeLogo /></span> Waze
                </button>
              </div>
              <button type="button" className="nav-picker-cancel" onClick={() => setNavTarget(null)}>{isEnglish ? "Cancel" : "Avbryt"}</button>
            </motion.section>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {selectedZone && !selectedParking && (
          <motion.aside className="zone-sheet" initial={{ opacity: 0, y: 25 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 20 }}>
            <button className="sheet-close" type="button" onClick={() => setSelectedZone(null)} aria-label={isEnglish ? "Close" : "Stäng"}><X size={17} /></button>
            <span className="zone-number" style={{ background: TARIFFS[selectedZone].color }}>{selectedZone}</span>
            <div><small>{isEnglish ? `Tariff zone ${selectedZone}` : `Taxeområde ${selectedZone}`}</small><h2>{isEnglish ? localizePlaceSubtitle(getCurrentPrice(selectedZone).label) : getCurrentPrice(selectedZone).label}</h2><p>{isEnglish ? localizePlaceSubtitle(TARIFFS[selectedZone].hours) : TARIFFS[selectedZone].hours}</p></div>
            <button type="button" onClick={() => { selectCategory(selectedZone); setSelectedZone(null); }}>{isEnglish ? "Show parking" : "Visa parkeringar"}</button>
          </motion.aside>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {routeInfo && (
          <motion.div className="route-banner" initial={{ opacity: 0, y: -20 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -20 }}>
            <span><Route size={22} /></span>
            <div>
              <small>{routeInfo.arrived ? "Framme" : routeInfo.fallback ? "Ungefärlig riktning" : routeInfo.tracking ? "Körläge aktivt" : "Snabbaste bilvägen"}</small>
              <strong>{routeInfo.arrived ? "Du är framme" : routeInfo.steps[routeInfo.currentStep]?.instruction ?? `${Math.max(1, Math.round(routeInfo.minutes))} min <i>·</i> ${formatDistance(routeInfo.distance)}`}</strong>
              <p>{routeInfo.arrived ? routeInfo.destination.name : `${formatRouteDistance(routeInfo.remainingMeters)} kvar · Till ${routeInfo.destination.name}`}</p>
              {!routeInfo.arrived && routeInfo.steps[routeInfo.currentStep + 1] ? <em>Nästa: {routeInfo.steps[routeInfo.currentStep + 1].instruction}</em> : null}
            </div>
            <button type="button" onClick={clearRoute} aria-label="Avsluta körläge"><X size={18} /></button>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {discTimer && (
          <motion.div className="route-banner disc-banner" initial={{ opacity: 0, y: -20 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -20 }}>
            <span><TimerIcon size={20} /></span>
            <div>
              <small>{discTimer.endsAt > clock ? "P-skiva igång" : "P-skivan har gått ut"}</small>
              <strong>{discTimer.endsAt > clock ? `${formatDuration(discTimer.endsAt - clock)} kvar` : "Flytta bilen"} · {discTimer.placeName}</strong>
            </div>
            <button type="button" onClick={cancelDiscTimer} aria-label="Avbryt P-skiva"><X size={18} /></button>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {favoritesOpen && (
          <motion.div className="modal-backdrop feature-modal-backdrop" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={() => setFavoritesOpen(false)}>
            <motion.section className="info-modal feature-modal" role="dialog" aria-modal="true" aria-labelledby="favorites-title" tabIndex={-1} initial={{ opacity: 0, y: 28, scale: 0.98 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: 18 }} onClick={(event) => event.stopPropagation()}>
              <button className="sheet-close" type="button" onClick={() => setFavoritesOpen(false)} aria-label="Stäng"><X size={19} /></button>
              <span className="info-icon favorite-icon"><Heart size={23} fill="currentColor" /></span>
              <h2 id="favorites-title">Favoritparkeringar</h2>
              <p>Dina sparade platser finns kvar på den här enheten.</p>
              {favorites.length ? (
                <div className="saved-place-list">
                  {favorites.map((favorite) => {
                    const copy = placeListCopy(favorite);
                    return (
                    <div className="saved-place-row" key={favorite.id}>
                      <button type="button" className="saved-place-main" onClick={() => showFavorite(favorite)}>
                        <span style={{ "--place-color": placeColor(favorite) } as React.CSSProperties}><ParkingCircle size={17} /></span>
                        <span><strong>{copy.heading}</strong><small>{copy.detail} · {placeTariffLabel(favorite)}</small></span>
                        <Navigation size={16} />
                      </button>
                      <button type="button" className="saved-place-remove" onClick={() => toggleFavorite(favorite)} aria-label={`Ta bort ${favorite.name}`}><Trash2 size={16} /></button>
                    </div>
                    );
                  })}
                </div>
              ) : (
                <div className="feature-empty"><Heart size={27} /><strong>Inga favoriter ännu</strong><span>Öppna en parkering och tryck på Favorit.</span></div>
              )}
            </motion.section>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {parkedCarOpen && (
          <motion.div className="modal-backdrop feature-modal-backdrop" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={() => setParkedCarOpen(false)}>
            <motion.section className="info-modal feature-modal parked-car-modal" role="dialog" aria-modal="true" aria-labelledby="parked-car-title" tabIndex={-1} initial={{ opacity: 0, y: 28, scale: 0.98 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: 18 }} onClick={(event) => event.stopPropagation()}>
              <button className="sheet-close" type="button" onClick={() => setParkedCarOpen(false)} aria-label="Stäng"><X size={19} /></button>
              <span className="info-icon parked-car-icon"><CarFront size={24} /></span>
              <h2 id="parked-car-title">Var parkerade jag?</h2>
              {parkedCar && !parkedCarEditing ? (
                <>
                  <p className="saved-car-status">
                    <Clock3 size={15} /> Sparad {new Date(parkedCar.savedAt).toLocaleString(LOCALE, { dateStyle: "medium", timeStyle: "short" })} · Stått {formatDuration(parkedCarAgeMs)}
                  </p>
                  {parkedCarIsOld ? (
                    <div className="warning-box old-car-warning">
                      <CircleAlert size={18} />
                      <span>
                        <strong>Gammal sparad bil ({Math.floor(parkedCarAgeMs / 86_400_000)} dygn sedan).</strong> Står bilen fortfarande kvar? Uppdatera eller ta bort den gamla posten.
                      </span>
                      <div className="old-car-actions">
                        <button type="button" onClick={startUpdatingSavedCar}>Uppdatera</button>
                        <button type="button" className="danger-action" onClick={() => { setParkedCar(null); setParkedCarOpen(false); showNotice("Den gamla bilplatsen togs bort"); }}>Ta bort</button>
                      </div>
                    </div>
                  ) : null}
                  {parkedCarMaxRemainingMs !== null ? (
                    <div className={`warning-box max-time-warning${parkedCarMaxRemainingMs <= 0 ? " is-expired" : ""}`}>
                      <TimerIcon size={18} />
                      <span>
                        <strong>
                          {parkedCarMaxRemainingMs <= 0
                            ? `Maxtid överskriden med ${formatDuration(-parkedCarMaxRemainingMs)}`
                            : `Maxtid ${formatDuration((parkedCar.maxMinutes ?? 0) * 60_000)} – ${formatDuration(parkedCarMaxRemainingMs)} kvar`}
                        </strong>{" "}
                        {parkedCarMaxRemainingMs <= 0 ? "Flytta bilen nu om den står kvar." : "Kontrollera skylten och flytta bilen i tid."}
                      </span>
                    </div>
                  ) : null}
                  <div className={`car-price-card ${parkedCarPrice ? (parkedCarPrice.amount === 0 ? "is-free" : "is-paid") : parkedCar.priceLabel ? (parkedCar.priceLabel === "Gratis" ? "is-free" : "is-paid") : "is-unknown"}`}>
                    <span className="car-price-amount">
                      {parkedCarPrice ? (parkedCarPrice.amount === 0 ? "Gratis just nu" : `${parkedCarPrice.amount} kr/tim just nu`) : parkedCar.priceLabel ?? "Taxa ej karterad här"}
                    </span>
                    {parkedCarEstimatedFee ? (
                      <span className="car-price-estimated">Uppskattad avgift hittills: <strong>{formatFeeAmount(parkedCarEstimatedFee.total)}</strong></span>
                    ) : parkedCar.priceLabel ? (
                      <span className="car-price-estimated">Kan inte beräknas automatiskt – sparat pris: <strong>{parkedCar.priceLabel}</strong></span>
                    ) : null}
                    <span className="car-price-next">{parkedCarStatus}</span>
                    {parkedCar.tariffLabel ? <small>{parkedCar.tariffLabel}</small> : parkedCar.priceLabel ? <small>Pris sparat från platsen</small> : null}
                  </div>
                  {parkedCarServiceWarning ? (
                    <div className="service-day-card">
                      <Clock3 size={18} />
                      <div>
                        <small>Servicetid nära bilen</small>
                        <strong>{formatServiceOccurrence(parkedCarServiceWarning.occurrence, new Date(clock))}</strong>
                        <span>{parkedCarServiceWarning.place.address} · {parkedCarServiceWarning.place.serviceText}</span>
                        <span>Närmaste tolkade servicetid inom 75 meter. Kontrollera alltid vägmärket på plats.</span>
                      </div>
                    </div>
                  ) : null}
                  {parkedCarFreeBoundary || parkedCarServiceWarning ? (
                    <>
                      <button type="button" className={`reminder-toggle ${parkedCar.reminder ? "is-on" : ""}`} aria-pressed={parkedCar.reminder} onClick={toggleParkingReminder}>
                        {parkedCar.reminder ? <BellRing size={17} /> : <Bell size={17} />}
                        <span>
                          {parkedCar.reminder ? "Påminnelse är på" : parkedCarFreeBoundary ? "Påminn mig innan avgiften ändras" : "Påminn mig innan servicetiden börjar"}
                          <small>{parkedCar.reminder ? `Varnar ${reminderLeadOf(parkedCar)} min innan avgiften ändras eller servicetiden börjar. Appen måste vara öppen för systemnotisen.` : "Du får en notis i appen innan det händer."}</small>
                        </span>
                      </button>
                      {parkedCar.reminder ? (
                        <div className="reminder-leads" role="group" aria-label="Välj framförhållning för påminnelsen">
                          {REMINDER_LEAD_OPTIONS.map((lead) => (
                            <button
                              key={lead}
                              type="button"
                              className={reminderLeadOf(parkedCar) === lead ? "active" : ""}
                              aria-pressed={reminderLeadOf(parkedCar) === lead}
                              onClick={() => setReminderLead(lead)}
                            >
                              {lead} min
                            </button>
                          ))}
                        </div>
                      ) : null}
                    </>
                  ) : null}
                  <div className="parked-car-details">
                    <div><small>Plats</small><strong>{parkedCar.address}</strong><span>{parkedCar.lat.toFixed(5)}, {parkedCar.lng.toFixed(5)}</span></div>
                    {parkedCar.placeName && <div><small>Parkering</small><strong>{parkedCar.placeName}</strong></div>}
                    {parkedCar.maxMinutes ? <div><small>Maxtid</small><strong>{formatDuration(parkedCar.maxMinutes * 60_000)}</strong></div> : null}
                    {parkedCar.reg && <div><small>Bil</small><strong className="reg-plate">{parkedCar.reg}</strong></div>}
                    {parkedCar.spot && <div><small>Våning / plats</small><strong>{parkedCar.spot}</strong></div>}
                    {parkedCar.note && <div><small>Anteckning</small><strong>{parkedCar.note}</strong></div>}
                  </div>
                  <div className="feature-action-grid">
                    <button type="button" className="modal-action" onClick={returnToParkedCar}><MapPin size={17} /> Visa på kartan</button>
                    <button type="button" onClick={() => parkedCarAsPlace && void buildRoute(parkedCarAsPlace)}><Navigation size={17} /> Navigera</button>
                    <button type="button" onClick={startUpdatingSavedCar}><Save size={17} /> Uppdatera</button>
                    <button type="button" className="danger-action" onClick={() => { const durationMs = parkedCar ? Date.now() - parkedCar.savedAt : 0; setParkedCar(null); setParkedCarOpen(false); showNotice("Den sparade bilplatsen raderades"); void maybeRequestInAppReview(durationMs); }}><Trash2 size={17} /> Radera</button>
                  </div>
                </>
              ) : (
                <>
                  <p>Platsen väljs i ordningen: vald parkering, GPS, vald kartposition, sökt plats och sist kartans mittpunkt.</p>
                  <div className="candidate-location"><MapPin size={18} /><span><small>Sparas från {parkedCarCandidate.source === "parking" ? "vald parkering" : parkedCarCandidate.source === "gps" ? "GPS" : parkedCarCandidate.source === "search" ? "sökning" : "kartan"}</small><strong>{parkedCarCandidate.address}</strong>{parkedCarCandidateTariff && <em>{`Taxa ${parkedCarCandidateTariff} · ${getCurrentPrice(parkedCarCandidateTariff).label}`}</em>}</span></div>
                  <div className="feature-form">
                    <label><span>Våning eller plats <small>valfritt</small></span><input value={parkedCarSpot} onChange={(event) => setParkedCarSpot(event.target.value)} maxLength={40} placeholder="T.ex. plan 2, plats 48" /></label>
                    <label><span>Anteckning <small>valfritt</small></span><input value={parkedCarNote} onChange={(event) => setParkedCarNote(event.target.value)} maxLength={80} placeholder="T.ex. nära den blå entrén" /></label>
                  </div>
                  <div className="modal-actions feature-form-actions">
                    <button type="button" className="modal-action" onClick={saveParkedCar}><Save size={17} /> Spara bilens plats</button>
                    {parkedCar && <button type="button" onClick={() => setParkedCarEditing(false)}>Avbryt</button>}
                  </div>
                </>
              )}
            </motion.section>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {vehicleProfileOpen && (
          <motion.div className="modal-backdrop feature-modal-backdrop" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={() => setVehicleProfileOpen(false)}>
            <motion.section className="info-modal feature-modal" role="dialog" aria-modal="true" aria-labelledby="vehicle-profile-title" tabIndex={-1} initial={{ opacity: 0, y: 28, scale: 0.98 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: 18 }} onClick={(event) => event.stopPropagation()}>
              <button className="sheet-close" type="button" onClick={() => setVehicleProfileOpen(false)} aria-label="Stäng"><X size={19} /></button>
              <span className="info-icon"><Settings2 size={24} /></span>
              <h2 id="vehicle-profile-title">Fordonsprofil</h2>
              <p>Profilen sparas på enheten. Filtret ändras först när du trycker på Spara och använd.</p>
              <div className="vehicle-profile-grid">
                {(Object.keys(VEHICLE_PROFILES) as VehicleProfile[]).map((profile) => {
                  const option = VEHICLE_PROFILES[profile];
                  return (
                    <button type="button" key={profile} className={vehicleProfileDraft === profile ? "active" : ""} onClick={() => setVehicleProfileDraft(profile)}>
                      <span>{profile === "ev" ? <Zap size={20} /> : profile === "mc" ? <Bike size={20} /> : profile === "disabled" ? <Accessibility size={20} /> : <CarFront size={20} />}</span>
                      <strong>{option.label}</strong><small>{option.description}</small>
                    </button>
                  );
                })}
              </div>
              <h3 className="map-view-heading">Kartläge</h3>
              <p className="map-view-text">3D låter dig luta och vrida kartan med två fingrar. 2D håller den alltid platt.</p>
              <div className="vehicle-profile-grid map-view-grid">
                <button type="button" className={map3dEnabled ? "active" : ""} onClick={() => setMap3d(true)}>
                  <span><BoxIcon size={20} /></span>
                  <strong>3D</strong><small>Luta och vrid kartan</small>
                </button>
                <button type="button" className={!map3dEnabled ? "active" : ""} onClick={() => setMap3d(false)}>
                  <span><MapIcon size={20} /></span>
                  <strong>2D</strong><small>Platt karta norr-upp</small>
                </button>
              </div>
              <h3 className="map-view-heading">P-skiva-timer</h3>
              <p className="map-view-text">Maxtid från skyltningen och en nedräkning visas på varje platskort. Stäng av om du inte vill ha P-skivepåminnelser.</p>
              <div className="vehicle-profile-grid map-view-grid">
                <button type="button" className={discEnabled ? "active" : ""} onClick={() => setDiscTimerEnabled(true)}>
                  <span><ParkingDiscIcon size={20} /></span>
                  <strong>På</strong><small>Knapp på platskorten</small>
                </button>
                <button type="button" className={!discEnabled ? "active" : ""} onClick={() => setDiscTimerEnabled(false)}>
                  <span><BellOff size={20} /></span>
                  <strong>Av</strong><small>Ingen P-skiva</small>
                </button>
              </div>
              <h3 className="map-view-heading">Registreringsnummer <small className="optional-tag">valfritt</small></h3>
              <p className="map-view-text">Visas på det sparade bilkortet. Praktiskt med flera bilar eller hyrbil.</p>
              <label className="reg-input-label">
                <input
                  value={vehicleRegDraft}
                  onChange={(event) => setVehicleRegDraft(normalizeReg(event.target.value))}
                  maxLength={7}
                  placeholder="T.ex. ABC123"
                  autoComplete="off"
                  spellCheck={false}
                  aria-label="Registreringsnummer"
                />
              </label>
              <button type="button" className="modal-action" onClick={saveVehicleProfile}><Settings2 size={17} /> Spara och använd {VEHICLE_PROFILES[vehicleProfileDraft].label}</button>
            </motion.section>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {infoOpen && (
          <motion.div className="modal-backdrop" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={() => setInfoOpen(false)}>
            <motion.section className="about-sheet" role="dialog" aria-modal="true" aria-labelledby="info-title" tabIndex={-1} initial={{ opacity: 0, y: 28, scale: 0.98 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: 18 }} onClick={(event) => event.stopPropagation()}>
              <button className="sheet-close" type="button" onClick={() => setInfoOpen(false)} aria-label="Stäng"><X size={19} /></button>
              <div className="about-hero">
                <img src={`${import.meta.env.BASE_URL}icon-96.png`} alt="" width={56} height={56} />
                <div>
                  <h2 id="info-title">Parkera smartare i Stockholm</h2>
                  <p>Taxa, plats och pris – direkt på kartan.</p>
                </div>
              </div>
              <div className="about-stats">
                <span><strong>5</strong> taxeområden</span>
                <span><strong>Gratis</strong> utan konto</span>
                <span><strong>Offline</strong> när du vill</span>
              </div>
              <div className="support-card">
                <img src={`${import.meta.env.BASE_URL}kofi-coffee.png`} alt="" className="support-coffee-icon" width={72} height={72} />
                <div className="support-content">
                  <h3 className="support-title">☕ THE WALL OF FAME</h3>
                  <p className="support-desc">Stöd utvecklingen av ParkiSthlm genom att bjuda mig på en kaffe. Ditt bidrag hjälper till att hålla appen gratis, utan reklam och i ständig förbättring!</p>
                  <a href="https://ko-fi.com/nrnworld" target="_blank" rel="noreferrer" className="support-kofi-btn" onClick={(event) => { event.preventDefault(); openExternalUrl("https://ko-fi.com/nrnworld"); }}>
                    <img src={`${import.meta.env.BASE_URL}kofi-coffee.png`} alt="" width={18} height={18} />
                    <span>Klicka här för att bjuda på en kaffe</span>
                  </a>
                </div>
              </div>
              <div className="about-grid">
                {[
                  { icon: <Wallet size={18} />, title: "Taxor", text: "Priser och tider från Stockholms stad. Helgdagar och lokala avvikelser kan förekomma." },
                  { icon: <Database size={18} />, title: "Live-parkering", text: "Hämtas från OpenStreetMap och sparas i telefonen." },
                  { icon: <Moon size={18} />, title: "Städtid snart", text: "Visar gator med städtid inom 24 tim där bilen måste flyttas. Sparade bilar varnas upp till 48 h i förväg." },
                  { icon: <Home size={18} />, title: "Boende", text: "Använder boendetaxan. Kontrollera tillstånd mot skylten." },
                  { icon: <CreditCard size={18} />, title: "Betalning", text: "Visar rätt appar per plats (Parkster, ePARK, EasyPark, Mobill, Aimo, APCOA, Autopay) – zonkoden på skylten avgör." },
                  { icon: <Gauge size={18} />, title: "Beläggning", text: "Inget öppet flöde för lediga platser finns. Garage visar total kapacitet, inte lediga platser just nu." },
                  { icon: <Bell size={18} />, title: "Påminnelser", text: "Skapas lokalt på enheten och kräver att appen/fliken hålls öppen." },
                  { icon: <WifiOff size={18} />, title: "Offline", text: "Karta, taxor och GPS fungerar utan nät. Ny sökning kräver internet." },
                  { icon: <ShieldCheck size={18} />, title: "Integritet", text: "På webben: cookiefri anonym statistik (Umami). I Android-appen: ingen statistik, ingen reklam och inga annons-ID." },
                ].map((item) => (
                  <div className="about-card" key={item.title}>
                    <span className="about-card-icon">{item.icon}</span>
                    <strong>{item.title}</strong>
                    <small>{item.text}</small>
                  </div>
                ))}
              </div>
              <div className="warning-box"><CircleAlert size={18} /><span><strong>Viktigt:</strong> Vägmärken och skyltning på plats gäller alltid före kartan.</span></div>
              <div className="source-links">
                <a href="https://parkering.stockholm/betala-parkering/taxeomraden-avgifter/" target="_blank" rel="noreferrer" onClick={(event) => { event.preventDefault(); openExternalUrl("https://parkering.stockholm/betala-parkering/taxeomraden-avgifter/"); }}>Stockholms stads taxor <ExternalLink size={14} /></a>
                <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer" onClick={(event) => { event.preventDefault(); openExternalUrl("https://www.openstreetmap.org/copyright"); }}>OpenStreetMap <ExternalLink size={14} /></a>
                <a href="https://nrnworld.one/ParkiSthlm/privacy.html" target="_blank" rel="noreferrer" onClick={(event) => { event.preventDefault(); openExternalUrl("https://nrnworld.one/ParkiSthlm/privacy.html"); }}>Integritetspolicy <ExternalLink size={14} /></a>
                {!isNativeApp() ? (
                  <a href="https://play.google.com/store/apps/details?id=one.nrnworld.parkisthlm" target="_blank" rel="noreferrer" onClick={(event) => { event.preventDefault(); openExternalUrl("https://play.google.com/store/apps/details?id=one.nrnworld.parkisthlm"); }}>ParkiSthlm på Google Play <ExternalLink size={14} /></a>
                ) : null}
              </div>
              <div className="modal-actions">
                <button type="button" className="modal-action" onClick={() => { saveOffline(); setInfoOpen(false); }}><Download size={17} /> {offlineReady ? "Offline-data är sparad" : offlineProgress ? "Laddar ner..." : "Spara offline"}</button>
                {!isNativeApp() && !isStandalone ? (
                  <button type="button" onClick={() => { setInfoOpen(false); void triggerHomeScreenInstall(); }}><Download size={17} /> Lägg till på hemskärmen</button>
                ) : null}
              </div>
            </motion.section>
          </motion.div>
        )}
      </AnimatePresence>

      {offlineDialogOpen && (
        <motion.div className="modal-backdrop" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={() => setOfflineDialogOpen(false)}>
          <motion.section className="info-modal" role="dialog" aria-modal="true" aria-labelledby="offline-dialog-title" tabIndex={-1} initial={{ opacity: 0, y: 28, scale: 0.98 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: 18 }} onClick={(e) => e.stopPropagation()}>
            <button className="sheet-close" type="button" onClick={() => setOfflineDialogOpen(false)} aria-label="Stäng"><X size={19} /></button>
            <span className="info-icon"><Download size={24} /></span>
            <h2 id="offline-dialog-title">{isEnglish ? "Save offline" : "Spara offline"}</h2>
            <p>
              {isEnglish
                ? <>Saves OpenStreetMap map tiles (zoom {OFFLINE_MIN_ZOOM}–{OFFLINE_MAX_ZOOM}) and parking data on this device so the map, tariffs, GPS and saved places work without internet.<br /><br /></>
                : <>Sparar OpenStreetMap-kartrutor (zoom {OFFLINE_MIN_ZOOM}–{OFFLINE_MAX_ZOOM}) och parkeringsdata lokalt på enheten så att kartan, taxor, GPS och sparade platser fungerar utan internet.<br /><br /></>}
              <strong>{isEnglish ? "Contents:" : "Innehåll:"}</strong> {isEnglish ? `${offlineTiles.length} map tiles + bundled parking data` : `${offlineTiles.length} kartrutor + paketerade parkeringsdata`}<br />
              <strong>{isEnglish ? "Estimated size:" : "Beräknad storlek:"}</strong> {isEnglish ? `approx. ${offlineTileSizeLabel(offlineTiles.length)} + approx. 15 MB parking data` : `ca ${offlineTileSizeLabel(offlineTiles.length)} + ca 15 MB parkeringsdata`}<br />
              <strong>{isEnglish ? "Last updated:" : "Senast uppdaterad:"}</strong> {new Date(lastUpdatedAt).toLocaleString(LOCALE, { dateStyle: "short", timeStyle: "short" })}<br />
              <strong>{isEnglish ? "Note:" : "Obs:"}</strong> {isEnglish ? "Address search still requires internet." : "Adressökning kräver fortfarande internet."}
            </p>
            {offlineTiles.length > MAX_OFFLINE_TILES ? (
              <div className="warning-box"><CircleAlert size={18} /><span><strong>{isEnglish ? "The area is too large." : "Området är för stort."}</strong> {isEnglish ? `Zoom in on the map and open the box again – max ${MAX_OFFLINE_TILES} tiles per download.` : `Zooma in kartan och öppna rutan igen – max ${MAX_OFFLINE_TILES} rutor per nedladdning.`}</span></div>
            ) : null}
            <div className="modal-actions">
              <button type="button" className="modal-action" onClick={startOfflineDownload} disabled={!offlineTiles.length || offlineTiles.length > MAX_OFFLINE_TILES}><Download size={17} /> {isEnglish ? "Start download" : "Starta nedladdning"}</button>
              {!isNativeApp() ? (
                <a className="modal-link-btn" href="https://play.google.com/store/apps/details?id=one.nrnworld.parkisthlm" target="_blank" rel="noreferrer" onClick={(e) => { e.preventDefault(); openExternalUrl("https://play.google.com/store/apps/details?id=one.nrnworld.parkisthlm"); }}>
                  <ExternalLink size={16} /> {isEnglish ? "Google Play (Android app)" : "Google Play (Android-app)"}
                </a>
              ) : null}
              <button type="button" onClick={() => setOfflineDialogOpen(false)}>{isEnglish ? "Cancel" : "Avbryt"}</button>
            </div>
          </motion.section>
        </motion.div>
      )}

      <AnimatePresence>
        {pwaInstallOpen && installPlatform && (
          <motion.div
            className="modal-backdrop pwa-install-backdrop"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={dismissPwaInstall}
          >
            <motion.section
              className="info-modal pwa-install-modal"
              role="dialog"
              aria-modal="true"
              aria-labelledby="pwa-install-title"
              initial={{ opacity: 0, y: 28, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 18, scale: 0.98 }}
              onClick={(event) => event.stopPropagation()}
            >
              <span className="info-icon pwa-install-icon"><Download size={24} /></span>
              <p className="pwa-install-eyebrow">PARKISTHLM</p>
              <h2 id="pwa-install-title">{manualInstallHelp ? "Installera via Chrome-menyn" : "Ha kartan nära till hands"}</h2>
              {installPlatform === "android" && manualInstallHelp ? (
                <>
                  <p>Chrome har inte lämnat något automatiskt installationsanrop. Installera istället direkt från Chrome:</p>
                  <ol className="pwa-install-steps">
                    <li><span>1</span><div>Tryck på <strong>⋮</strong> uppe till höger i Chrome.</div></li>
                    <li><span>2</span><div>Välj <strong>Lägg till på startskärmen</strong> eller <strong>Installera app</strong>.</div></li>
                    <li><span>3</span><div>Välj <strong>Installera</strong>, inte Skapa genväg.</div></li>
                  </ol>
                </>
              ) : installPlatform === "android" ? (
                <>
                  <p>Installera ParkiSthlm som en riktig webbapp, inte som en vanlig genväg.</p>
                  <ol className="pwa-install-steps">
                    <li><span>1</span><div>Tryck på <strong>Installera appen</strong> nedan.</div></li>
                    <li><span>2</span><div>Om ingen ruta öppnas: välj webbläsarens meny och sedan <strong>Installera app</strong>.</div></li>
                  </ol>
                </>
              ) : (
                <>
                  <p>Du kan lägga till ParkiSthlm på hemskärmen och öppna den som en vanlig app.</p>
                  <ol className="pwa-install-steps">
                    <li><span>1</span><div>Tryck på <strong>Dela</strong> i Safari.</div></li>
                    <li><span>2</span><div>Välj <strong>Lägg till på hemskärmen</strong>.</div></li>
                    <li><span>3</span><div>Kontrollera att <strong>Öppna som webbapp</strong> är aktiverat och tryck på Lägg till.</div></li>
                  </ol>
                </>
              )}
              <div className="modal-actions pwa-install-actions">
                <button ref={installActionRef} type="button" className="modal-action" onClick={() => void handlePwaInstall()}>
                  <Download size={17} /> {manualInstallHelp ? "Fortsätt via Chrome-menyn" : installPlatform === "android" ? "Installera appen" : "Jag förstår"}
                </button>
                <button type="button" onClick={dismissPwaInstall}>Inte nu</button>
              </div>
            </motion.section>
          </motion.div>
        )}
      </AnimatePresence>

      {offlineProgress && (
        <motion.div className="toast" initial={{ opacity: 0, y: 18, scale: 0.96 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: 14 }}>
          <div className="offline-progress">
            <RefreshCw className="spin" size={16} />
            <span>Laddar ner kartdata... {offlineProgress.cached}/{offlineProgress.total} rutor</span>
          </div>
          <div className="offline-progress-bar">
            <div className="offline-progress-fill" style={{ width: `${(offlineProgress.cached / offlineProgress.total) * 100}%` }} />
          </div>
        </motion.div>
      )}

      <AnimatePresence>
        {notice && (
          <motion.div className="toast" initial={{ opacity: 0, y: 18, scale: 0.96 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: 14 }}>
            <Crosshair size={17} /> {notice}
            {noticeAction ? (
              <button
                type="button"
                className="toast-action"
                onClick={() => {
                  setNotice(null);
                  setNoticeAction(null);
                  noticeAction.run();
                }}
              >
                {noticeAction.label}
              </button>
            ) : null}
          </motion.div>
        )}
      </AnimatePresence>
    </main>
  );
}

export default App;
