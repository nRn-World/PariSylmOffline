// Delbara djuplänkar för platser, områden, gator, taxor och filter.
import type { TariffId } from "./data";
import type { CategoryFilter, EvConnectorFilter } from "./place-filtering";

export type DeepLinkSort = "distance" | "price" | "free" | "power";

export type DeepLinkReference = {
  lat: number;
  lng: number;
  label?: string;
  radiusKm?: number;
};

export type DeepLinkTarget = {
  spotId?: string;
  lat?: number;
  lng?: number;
  title?: string;
  area?: string;
  street?: string;
  tariff?: TariffId;
  filter?: CategoryFilter;
  query?: string;
  reference?: DeepLinkReference;
  sort?: DeepLinkSort;
  cleaning?: boolean;
  residentDistrict?: string;
  evPower?: number;
  evConnector?: EvConnectorFilter;
  evOperator?: string;
  evFree?: boolean;
  includeRestricted?: boolean;
};

const VALID_FILTERS = new Set<string>(["all", "free", "garage", "street", "disabled", "ev", "mc", "resident"]);

function parseCoord(value: string | null): number | undefined {
  if (value === null || value.trim() === "") return undefined;
  const num = Number(value);
  return Number.isFinite(num) ? num : undefined;
}

export function parseDeepLink(search: string): DeepLinkTarget | null {
  const params = new URLSearchParams(search);
  const spotId = params.get("spot")?.trim() || undefined;
  const latNum = parseCoord(params.get("lat"));
  const lngNum = parseCoord(params.get("lng"));
  const title = params.get("title")?.trim() || undefined;
  const area = params.get("area")?.trim() || undefined;
  const street = params.get("street")?.trim() || undefined;
  const tariffNum = params.has("tariff") ? Number(params.get("tariff")) : NaN;
  const rawFilter = params.get("filter")?.trim();
  const query = params.get("q")?.trim() || undefined;

  const tariff = tariffNum >= 1 && tariffNum <= 5 ? (tariffNum as TariffId) : undefined;
  const filter: CategoryFilter | undefined =
    tariff ?? (rawFilter && VALID_FILTERS.has(rawFilter) ? (rawFilter as CategoryFilter) : undefined);

  const hasCoords = latNum !== undefined && lngNum !== undefined;
  const refLat = parseCoord(params.get("refLat"));
  const refLng = parseCoord(params.get("refLng"));
  const refLabel = params.get("refLabel")?.trim() || query || area || street || undefined;
  const refRadiusRaw = Number(params.get("radius"));
  const refRadius = params.has("radius") && Number.isFinite(refRadiusRaw) && refRadiusRaw >= 0.2 && refRadiusRaw <= 15 ? refRadiusRaw : undefined;
  const reference = refLat !== undefined && refLng !== undefined
    ? { lat: refLat, lng: refLng, label: refLabel, radiusKm: refRadius }
    : undefined;
  const rawSort = params.get("sort")?.trim();
  const sort: DeepLinkSort | undefined = rawSort === "distance" || rawSort === "price" || rawSort === "free" || rawSort === "power" ? rawSort : undefined;
  const cleaning = params.get("cleaning") === "1";
  const rawConnector = params.get("evConnector")?.trim();
  const evConnector: EvConnectorFilter | undefined = rawConnector === "all" || rawConnector === "type2" || rawConnector === "ccs" || rawConnector === "chademo" || rawConnector === "tesla" ? rawConnector : undefined;
  const rawPower = Number(params.get("evPower"));
  const evPower = params.has("evPower") && Number.isFinite(rawPower) && rawPower >= 0 && rawPower <= 400 ? rawPower : undefined;
  const evOperator = params.get("evOperator")?.trim().slice(0, 60) || undefined;
  const evFree = params.get("evFree") === "1";
  const includeRestricted = params.get("restricted") === "1";
  const residentDistrict = (params.get("resident")?.trim() || (filter === "resident" ? area : undefined))?.slice(0, 80) || undefined;

  if (!spotId && !hasCoords && !area && !street && !filter && !query && !reference) return null;

  return {
    spotId,
    lat: hasCoords ? latNum : undefined,
    lng: hasCoords ? lngNum : undefined,
    title,
    area,
    street,
    tariff,
    filter,
    query,
    reference,
    sort,
    cleaning,
    residentDistrict,
    evPower,
    evConnector,
    evOperator,
    evFree,
    includeRestricted,
  };
}

export function buildDeepLinkUrl(
  baseOriginPath: string,
  options: {
    spot?: { id: string; lat: number; lng: number; name: string } | null;
    category?: CategoryFilter;
    query?: string;
    area?: string;
    street?: string;
    reference?: DeepLinkReference | null;
    sort?: DeepLinkSort;
    cleaning?: boolean;
    residentDistrict?: string;
    evPower?: number;
    evConnector?: EvConnectorFilter;
    evOperator?: string;
    evFree?: boolean;
    includeRestricted?: boolean;
  },
): string {
  const params = new URLSearchParams();
  if (options.spot) {
    params.set("spot", options.spot.id);
    params.set("lat", options.spot.lat.toFixed(5));
    params.set("lng", options.spot.lng.toFixed(5));
    params.set("title", options.spot.name);
  } else {
    if (typeof options.category === "number") {
      params.set("tariff", String(options.category));
    } else if (options.category && options.category !== "all") {
      params.set("filter", options.category);
    }
    if (options.area) params.set("area", options.area);
    if (options.street) params.set("street", options.street);
    const q = options.query?.trim();
    if (q) params.set("q", q);
    if (options.residentDistrict && options.residentDistrict !== "all") params.set("resident", options.residentDistrict);
    if (options.sort && options.sort !== "distance") params.set("sort", options.sort);
    if (options.cleaning) params.set("cleaning", "1");
    if (options.evPower && options.evPower > 0) params.set("evPower", String(options.evPower));
    if (options.evConnector && options.evConnector !== "all") params.set("evConnector", options.evConnector);
    if (options.evOperator && options.evOperator !== "all") params.set("evOperator", options.evOperator.slice(0, 60));
    if (options.evFree) params.set("evFree", "1");
    if (options.includeRestricted) params.set("restricted", "1");
    if (options.reference && Number.isFinite(options.reference.lat) && Number.isFinite(options.reference.lng)) {
      params.set("refLat", options.reference.lat.toFixed(5));
      params.set("refLng", options.reference.lng.toFixed(5));
      if (options.reference.label) params.set("refLabel", options.reference.label.slice(0, 120));
      if (options.reference.radiusKm && Number.isFinite(options.reference.radiusKm)) params.set("radius", options.reference.radiusKm.toFixed(2).replace(/\.?0+$/, ""));
    }
  }
  const qs = params.toString();
  return qs ? `${baseOriginPath}?${qs}` : baseOriginPath;
}

export function buildShareTitle(
  english: boolean,
  placeName?: string,
  category?: CategoryFilter,
  query?: string,
): string {
  if (placeName) return `${placeName} · ParkiSthlm`;
  if (typeof category === "number") {
    return english ? `Tariff ${category} · ParkiSthlm` : `Taxa ${category} · ParkiSthlm`;
  }
  if (query?.trim()) return `${query.trim()} · ParkiSthlm`;
  if (category && category !== "all") {
    const labels: Record<string, { sv: string; en: string }> = {
      free: { sv: "Gratis parkering", en: "Free parking" },
      garage: { sv: "Parkeringsgarage", en: "Parking garages" },
      street: { sv: "Gatuparkering", en: "Street parking" },
      disabled: { sv: "Parkering för rörelsehindrade", en: "Accessible parking" },
      ev: { sv: "Elbilsladdning", en: "EV charging" },
      mc: { sv: "MC-parkering", en: "Motorcycle parking" },
      resident: { sv: "Boendeparkering", en: "Resident parking" },
    };
    const entry = labels[category];
    if (entry) return `${english ? entry.en : entry.sv} · ParkiSthlm`;
  }
  return english
    ? "ParkiSthlm – Parking, tariffs & charging in Stockholm"
    : "ParkiSthlm – parkering, taxor och avgifter i Stockholm";
}

export function buildShareDescription(
  english: boolean,
  placeName?: string,
  detail?: string,
  price?: string,
): string {
  if (placeName) {
    if (english) return [placeName, detail, price].filter(Boolean).join(" · ");
    return [placeName, detail, price].filter(Boolean).join(" · ");
  }
  return english
    ? "Compare parking prices, current rates, charging and street cleaning in Stockholm."
    : "Jämför parkeringspriser, aktuell taxa, laddning och städtid i Stockholm.";
}
