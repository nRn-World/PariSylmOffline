// Slår ihop fristående laddstationer (OCM/NOBIL/OSM) med gatuparkeringen på samma gata
// så att laddning visas som en egenskap på parkeringsplatsen i stället för en separat träff.
import { distanceKm, type ParkingPlace } from "./data";
import { hasEvCharging, maxPowerKw, mergeEvConnectionLists } from "./ev-grouping";

function fold(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

export function streetKeyForCharging(value: string): string {
  return fold(value)
    .replace(/^nära\s+|^nara\s+/, "")
    .replace(/,.*$/, "")
    .replace(/\s+\d+[a-z]?(?:\s*[-–]\s*\d+[a-z]?)?\s*[a-z]?$/, "")
    .replace(/\s+/g, " ")
    .trim();
}

function isStreetCharger(place: ParkingPlace): boolean {
  if (!hasEvCharging(place)) return false;
  if (place.kind === "garage") return false;
  if (place.source !== "ocm" && place.source !== "nobil" && place.source !== "osm" && place.source !== "osm-ev") return false;
  // Official street rules and local curated places are parking hosts, never chargers to remove.
  return !place.tariff && !place.free && !place.mcTariff;
}

function isStreetHost(place: ParkingPlace): boolean {
  if (place.kind !== "street" || place.source !== "stockholm-open-data") return false;
  if ((place.disabledSpaces ?? 0) > 0 || (place.mcSpaces ?? 0) > 0 || place.mcTariff) return false;
  return true;
}

export function mergeStreetChargingIntoParking(places: ParkingPlace[]): ParkingPlace[] {
  const hosts = places.filter(isStreetHost);
  if (hosts.length === 0) return places;

  const hostByStreet = new Map<string, ParkingPlace[]>();
  for (const host of hosts) {
    const key = streetKeyForCharging(host.address || host.name);
    if (!key) continue;
    const list = hostByStreet.get(key);
    if (list) list.push(host);
    else hostByStreet.set(key, [host]);
  }

  const mergedInto = new Map<string, ParkingPlace>();
  const removed = new Set<string>();
  const aliasesByHost = new Map<string, string[]>();

  for (const charger of places) {
    if (!isStreetCharger(charger)) continue;
    const key = streetKeyForCharging(charger.address) || streetKeyForCharging(charger.name);
    if (!key) continue;
    const candidates = hostByStreet.get(key);
    if (!candidates || candidates.length === 0) continue;
    let host: ParkingPlace | undefined;
    let best = Number.POSITIVE_INFINITY;
    for (const candidate of candidates) {
      const km = distanceKm([charger.lat, charger.lng], [candidate.lat, candidate.lng]);
      if (km <= 0.75 && km < best) {
        host = candidate;
        best = km;
      }
    }
    if (!host) continue;

    const existing = mergedInto.get(host.id) ?? host;
    const connections = mergeEvConnectionLists([existing.evConnections, charger.evConnections]);
    const next: ParkingPlace = {
      ...existing,
      evCharging: true,
      evConnections: connections.length > 0 ? connections : existing.evConnections,
      evMaxKw: maxPowerKw(connections, existing.evMaxKw ?? charger.evMaxKw),
      evUsageCost: existing.evUsageCost ?? charger.evUsageCost,
      evPriceText: existing.evPriceText ?? charger.evPriceText,
      evStatusText: existing.evStatusText ?? charger.evStatusText,
    };
    const knownCount = connections.reduce((sum, c) => sum + (c.quantityUnknown ? 0 : Math.max(1, c.quantity || 1)), 0);
    if (knownCount > 0) next.evSpaces = knownCount;
    // Bevara laddoperatörens namn så att sökning på t.ex. E.ON hittar parkeringen.
    const operators = [existing.operator, charger.operator]
      .filter((value): value is string => Boolean(value && value.trim()))
      .flatMap((value) => value.split(" / ").map((part) => part.trim()))
      .filter(Boolean);
    const uniqueOperators = Array.from(new Set(operators));
    if (uniqueOperators.length > 0) next.operator = uniqueOperators.join(" / ");
    mergedInto.set(host.id, next);
    removed.add(charger.id);
    const aliases = aliasesByHost.get(host.id) ?? [];
    aliases.push(charger.name, charger.address);
    aliasesByHost.set(host.id, aliases);
  }

  if (removed.size === 0) return places;
  return places
    .filter((place) => !removed.has(place.id))
    .map((place) => {
      const merged = mergedInto.get(place.id);
      if (!merged) return place;
      const aliases = aliasesByHost.get(place.id) ?? [];
      const knownAliases = new Set([...(merged.aliases ?? []), ...aliases].filter(Boolean));
      return { ...merged, aliases: knownAliases.size > 0 ? [...knownAliases] : undefined };
    });
}
