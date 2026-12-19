// EV-gruppering, OCM/OSM-anslutningstolkning, prisöversättning och åtkomstfiltrering.
import type { EvConnection, ParkingPlace } from "./data";

export function hasEvCharging(place: ParkingPlace): boolean {
  return Boolean(place.evCharging) || (place.evSpaces ?? 0) > 0 || (place.evConnections?.length ?? 0) > 0;
}

const OCM_CONNECTION_NAMES: Record<number, string> = {
  1: "Type 1 (J1772)",
  2: "CHAdeMO",
  25: "Type 2 (Uttag)",
  27: "Tesla Supercharger",
  28: "Schuko",
  30: "Tesla (Model S/X)",
  32: "CCS (Type 1)",
  33: "CCS (Type 2)",
  1036: "Type 2 (Fast kabel)",
};

export function mapOcmConnectionType(id: number | undefined, title?: string): string {
  if (typeof id === "number" && OCM_CONNECTION_NAMES[id]) return OCM_CONNECTION_NAMES[id];
  return title?.trim() || "Okänt uttag";
}

export function localizeEvType(type: string, english: boolean): string {
  const value = type.trim();
  if (!english) {
    return value
      .replace(/\bType\s*(\d)\b/gi, "Typ $1")
      .replace(/\bTyp\s*(\d)\s*-?\s*uttag\b/gi, "Typ $1 (uttag)")
      .replace(/\(Uttag\)/g, "(uttag)")
      .replace(/\(Fast kabel\)/gi, "(fast kabel)")
      .replace(/^Unknown connector$|^Okänt uttag$/i, "Okänt uttag");
  }
  return value
    .replace(/\bTyp\s*(\d)\b/gi, "Type $1")
    .replace(/\bType\s*(\d)\s*-?\s*uttag\b/gi, "Type $1 (Socket)")
    .replace(/\(Uttag\)|\(uttag\)/g, "(Socket)")
    .replace(/\(Fast kabel\)|\(fast kabel\)/gi, "(Tethered cable)")
    .replace(/^Okänt uttag$|^Unknown connector$/i, "Unknown connector");
}

export function localizeEvStatus(status: string, english: boolean): string {
  if (!english) return status;
  const map: Record<string, string> = {
    "Status okänd": "Status unknown",
    Operativ: "Operational",
    "Delvis operativ": "Partly operational",
    Stängd: "Closed",
    "Under uppbyggnad": "Under construction",
    "Planerad": "Planned",
  };
  return map[status] ?? status;
}

export function normalizeEvConnectorGroup(typeName: string): "type2" | "ccs" | "chademo" | "tesla" | "other" {
  const lower = typeName.toLowerCase();
  if (lower.includes("ccs")) return "ccs";
  if (lower.includes("chademo")) return "chademo";
  if (lower.includes("tesla")) return "tesla";
  if (lower.includes("type 2") || lower.includes("type2") || lower.includes("typ 2")) return "type2";
  return "other";
}

/**
 * Skyddar mot felmärkt källdata (t.ex. Parkaden i OCM där 12 kW Type 2 märkts som DC).
 * Type 2 under 40 kW är alltid växelström (AC).
 */
export function normalizeEvCurrentType(
  rawCurrentType: string,
  connectorType: string,
  powerKW: number,
  voltage = 0,
): string {
  const group = normalizeEvConnectorGroup(connectorType);
  if (group === "type2" && powerKW > 0 && powerKW < 40 && /\bdc\b/i.test(rawCurrentType)) {
    return voltage >= 380 || powerKW >= 7.4 ? "AC (Trefas)" : "AC";
  }
  return rawCurrentType;
}

export function parsePowerNumber(raw: string | undefined): number {
  if (!raw) return 0;
  const match = /(\d+(?:[.,]\d+)?)/.exec(raw);
  return match ? Number(match[1].replace(",", ".")) : 0;
}

export function parseOsmEvSockets(tags: Record<string, string | undefined>): EvConnection[] {
  const connections: EvConnection[] = [];
  const seenKeys = new Set<string>();
  for (const [key, value] of Object.entries(tags)) {
    const match = /^socket:([^:]+)$/.exec(key);
    if (!match || !value || value === "no") continue;
    const rawKind = match[1];
    if (seenKeys.has(rawKind)) continue;
    seenKeys.add(rawKind);

    const qtyNum = Number(value);
    const quantity = Number.isFinite(qtyNum) && qtyNum > 0 ? Math.min(200, Math.round(qtyNum)) : 1;
    const outputRaw = tags[`socket:${rawKind}:output`];
    const voltageRaw = tags[`socket:${rawKind}:voltage`];
    const currentRaw = tags[`socket:${rawKind}:current`];
    const powerKW = parsePowerNumber(outputRaw);
    const voltage = parsePowerNumber(voltageRaw);
    const amps = parsePowerNumber(currentRaw);

    let type = rawKind.toUpperCase();
    if (rawKind === "type2") type = "Type 2 (Uttag)";
    else if (rawKind === "type2_cable") type = "Type 2 (Fast kabel)";
    else if (rawKind === "type2_combo") type = "CCS (Type 2)";
    else if (rawKind === "chademo") type = "CHAdeMO";
    else if (rawKind === "tesla_supercharger" || rawKind === "tesla") type = "Tesla Supercharger";
    else if (rawKind === "schuko") type = "Schuko";

    connections.push({
      quantity,
      powerKW,
      type,
      status: "Status okänd",
      currentType: powerKW >= 40 ? "DC" : "AC",
      amps,
      voltage,
    });
  }
  return aggregateEvConnections(connections);
}

export function aggregateEvConnections(connections: EvConnection[]): EvConnection[] {
  const grouped = new Map<string, EvConnection>();
  for (const conn of connections) {
    const kwKey = Math.round((conn.powerKW || 0) * 10) / 10;
    const key = `${conn.type}|${kwKey}|${conn.status || ""}|${conn.quantityUnknown ? "unknown" : "known"}`;
    const existing = grouped.get(key);
    if (existing) {
      if (!conn.quantityUnknown) existing.quantity += Math.max(1, conn.quantity || 1);
    } else {
      grouped.set(key, {
        ...conn,
        quantity: conn.quantityUnknown ? 1 : Math.max(1, conn.quantity || 1),
        powerKW: conn.powerKW || 0,
      });
    }
  }
  return Array.from(grouped.values()).sort((a, b) => b.powerKW - a.powerKW || b.quantity - a.quantity);
}

export function maxPowerKw(connections: EvConnection[] | undefined, fallbackMaxKw?: number): number {
  const connMax = (connections ?? []).reduce((max, c) => Math.max(max, c.powerKW || 0), 0);
  return Math.max(connMax, fallbackMaxKw ?? 0);
}

// Antal uttag räknas bara från riktiga uttagsrader. Aggregerade "laddplatser" från
// parkeringskapacitet (t.ex. NOBIL/API-fält) får aldrig visas som antal uttag.
export function totalConnectorCount(connections: EvConnection[] | undefined, _fallbackSpaces?: number): number {
  return (connections ?? []).reduce((acc, c) => acc + (c.quantityUnknown ? 0 : Math.max(1, c.quantity || 1)), 0);
}

// Slår ihop uttagslistor från flera källor för samma station utan dubbelräkning:
// per kontakttyp/effekt/status behålls högsta antalet i stället för summan.
export function mergeEvConnectionLists(lists: Array<EvConnection[] | undefined>): EvConnection[] {
  const best = new Map<string, EvConnection>();
  for (const list of lists) {
    if (!list || list.length === 0) continue;
    for (const conn of aggregateEvConnections(list)) {
      const kwKey = Math.round((conn.powerKW || 0) * 10) / 10;
      const key = `${conn.type}|${kwKey}|${conn.status || ""}`;
      const existing = best.get(key);
      if (!existing) {
        best.set(key, { ...conn, quantity: conn.quantityUnknown ? 1 : Math.max(1, conn.quantity || 1) });
      } else if (existing.quantityUnknown && !conn.quantityUnknown) {
        best.set(key, { ...conn, quantity: Math.max(1, conn.quantity || 1), quantityUnknown: false });
      } else if (!existing.quantityUnknown && !conn.quantityUnknown && Math.max(1, conn.quantity || 1) > existing.quantity) {
        best.set(key, { ...existing, quantity: Math.max(1, conn.quantity || 1) });
      }
    }
  }
  return Array.from(best.values()).sort((a, b) => b.powerKW - a.powerKW || b.quantity - a.quantity);
}

export type ParsedEvCost = {
  priceText: string;
  known: boolean;
  free: boolean;
  evFree: boolean;
  amount: number | null;
  unit: "kWh" | "hour" | "fixed" | "unknown";
};

function formatEvAmount(amount: number, english: boolean): string {
  const fixed = Number.isInteger(amount) ? String(amount) : amount.toFixed(2).replace(/0$/, "").replace(/\.$/, "");
  return english ? fixed : fixed.replace(".", ",");
}

/** Tolkar laddpris från OCM/OSM och formaterar det på valt språk. */
export function parseEvUsageCost(rawCost: string | undefined, english: boolean): ParsedEvCost {
  const trimmed = (rawCost ?? "").trim();
  if (!trimmed || /^unknown$|^okänt$|^okand$/i.test(trimmed)) {
    return {
      priceText: english ? "Charging price unknown" : "Laddpris okänt",
      known: false,
      free: false,
      evFree: false,
      amount: null,
      unit: "unknown",
    };
  }
  const lower = trimmed.toLowerCase();

  if (/included in parking/i.test(lower)) {
    return {
      priceText: english ? "Included in parking fee" : "Ingår i parkeringsavgiften",
      known: true,
      free: false,
      evFree: false,
      amount: null,
      unit: "fixed",
    };
  }

  const freeWord = /^\s*free\b|\bgratis\b|^0(?:[.,]0+)?\s*(?:sek|kr|eur|€)?(?:\s|$)/i.test(lower);
  if (freeWord) {
    const parkingApplies = /parking\s+fee|parkeringsavgift/.test(lower);
    return {
      priceText: parkingApplies
        ? (english ? "Free charging (parking fee may apply)" : "Gratis laddning (p-avgift kan gälla)")
        : (english ? "Free charging" : "Gratis laddning"),
      known: true,
      free: !parkingApplies,
      evFree: true,
      amount: 0,
      unit: "fixed",
    };
  }

  const amountMatch = /(\d+(?:[.,]\d+)?)/.exec(trimmed);
  if (!amountMatch) {
    return {
      priceText: english ? "Charging price unknown" : "Laddpris okänt",
      known: false,
      free: false,
      evFree: false,
      amount: null,
      unit: "unknown",
    };
  }
  const amount = Number(amountMatch[1].replace(",", "."));
  if (!Number.isFinite(amount)) {
    return {
      priceText: english ? "Charging price unknown" : "Laddpris okänt",
      known: false,
      free: false,
      evFree: false,
      amount: null,
      unit: "unknown",
    };
  }

  const currencyMatch = /(sek|kr|eur|€|usd|\$|nok|dkk)/i.exec(trimmed);
  const rawCurrency = (currencyMatch?.[1] ?? "SEK").toLowerCase();
  const isSek = rawCurrency === "sek" || rawCurrency === "kr";
  const currency = isSek ? (english ? "SEK" : "kr")
    : rawCurrency === "€" || rawCurrency === "eur" ? "EUR"
      : rawCurrency === "$" || rawCurrency === "usd" ? "USD"
        : rawCurrency.toUpperCase();

  let unit: ParsedEvCost["unit"] = "unknown";
  if (/kwh|kilo.?watt/i.test(lower)) unit = "kWh";
  else if (/per\s*hour|\/\s*h(?:our)?\b|\bhour\b|\btim(?:me|mar)?\b|\bhr\b/i.test(lower)) unit = "hour";
  else if (/session|minut|\bmin\b|flat|fixed|dag|\bday\b|parking/i.test(lower)) unit = "fixed";

  // Laddpriser anges per kWh när källan saknar enhet (t.ex. OCM "5,9 SEK Cheaper in the app").
  // Utan enhet blir beloppet missvisande och kan förväxlas med parkeringspris.
  if (unit === "unknown") unit = "kWh";
  const unitLabel = unit === "kWh"
    ? "/kWh"
    : unit === "hour"
      ? (english ? "/h" : "/tim")
      : unit === "fixed"
        ? ""
        : "";
  const amountText = formatEvAmount(amount, english);
  const base = `${amountText} ${currency}${unitLabel}`.trim();
  const foreignNote = !isSek && !english ? " (från källan)" : "";
  return {
    priceText: `${base}${foreignNote}`,
    known: true,
    free: amount === 0,
    evFree: amount === 0,
    amount,
    unit,
  };
}

export function translateEvUsageCost(
  rawCost: string | undefined,
  english: boolean,
): { priceText: string; free: boolean; evFree: boolean } {
  const parsed = parseEvUsageCost(rawCost, english);
  return { priceText: parsed.priceText, free: parsed.free, evFree: parsed.evFree };
}

export function formatKw(kw: number, english: boolean): string {
  if (!Number.isFinite(kw) || kw <= 0) return "";
  const value = english ? String(kw) : String(kw).replace(".", ",");
  return `${value} kW`;
}

export function formatEvSummary(connections: EvConnection[] | undefined, english: boolean): string {
  if (!connections || connections.length === 0) {
    return english ? "Connector info missing" : "Uttagsinfo saknas";
  }
  return connections
    .slice(0, 3)
    .map((c) => {
      const kw = c.powerKW > 0 ? ` ${formatKw(c.powerKW, english)}` : "";
      return c.quantityUnknown ? `${localizeEvType(c.type, english)}${kw}` : `${c.quantity}× ${localizeEvType(c.type, english)}${kw}`;
    })
    .join(" · ");
}
