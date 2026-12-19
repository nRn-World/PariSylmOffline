// Single source of truth för filtrering av lista, kartmarkörer och räknare.
import { distanceKm, type LatLng, type ParkingPlace, type TariffId } from "./data";
import { hasEvCharging, maxPowerKw, normalizeEvConnectorGroup } from "./ev-grouping";
import { resolvePriceNow } from "./price-now";

export type CategoryFilter = "all" | "free" | "garage" | "street" | "disabled" | "ev" | "mc" | "resident" | TariffId;
export type VehicleProfile = "car" | "ev" | "mc" | "disabled";
export type EvConnectorFilter = "all" | "type2" | "ccs" | "chademo" | "tesla";

export type FilterCriteria = {
  category: CategoryFilter;
  vehicleProfile: VehicleProfile;
  cleaningSoonOnly: boolean;
  evConnector: EvConnectorFilter;
  evMinPower: number;
  evOperator: string;
  evFreeOnly: boolean;
  // Gratis + Elbil samtidigt: gratis just nu (parkering) eller gratis laddning /
  // laddning som ingår i parkeringsavgiften, kombinerat med aktiv kategori (Elbil).
  freeOnly?: boolean;
  residentDistrict: string;
  includeRestricted?: boolean;
  areaScope: { center: LatLng; radiusKm: number; bounds?: { north: number; south: number; east: number; west: number } } | null;
  limitToArea: boolean;
  now?: Date;
  isCleaningSoon: (place: ParkingPlace) => boolean;
  isResidentPlace: (place: ParkingPlace) => boolean;
};

function isEvOnlyPlace(place: ParkingPlace): boolean {
  return hasEvCharging(place) && (place.source === "ocm" || place.source === "nobil" || place.source === "osm-ev");
}

function isResidentOnlyLabel(place: ParkingPlace): boolean {
  const label = `${place.typeLabel ?? ""} ${place.name}`.toLowerCase();
  return /endast bes/.test(label) || /\bp\s*boende\b/.test(label) || /endast boende/.test(label);
}

// Reserverad PRH- eller MC-plats enligt föreskrift. En vanlig parkeringsanläggning som
// har några PRH-/MC-platser bland besöksplatserna är inte reserverad och ska visas som
// vanlig parkering (med sitt vanliga pris).
function isReservedDisabledPlace(place: ParkingPlace): boolean {
  return place.kind === "street" && (place.disabledSpaces ?? 0) > 0;
}

function isReservedMcPlace(place: ParkingPlace): boolean {
  return place.kind === "street" && (place.mcSpaces ?? 0) > 0;
}

function matchesProfileAccess(place: ParkingPlace, profile: VehicleProfile, category: CategoryFilter): boolean {
  const ev = hasEvCharging(place);
  const isDisabledStreet = isReservedDisabledPlace(place) && !place.mcTariff && !ev;
  const isMcOnly = isReservedMcPlace(place) && !ev && !(place.disabledSpaces ?? 0);

  // En uttryckligen vald specialkategori (t.ex. Rörelsehindrad eller MC) visar alltid sin kategori.
  if (category === "disabled") return isReservedDisabledPlace(place) && !ev;
  if (category === "mc") return isReservedMcPlace(place) && !ev;
  if (category === "resident") return Boolean(place.isResidentPermit) && !isReservedDisabledPlace(place) && !isMcOnly && !ev && place.kind !== "garage";

  // Fordonsprofilen "Bil" döljer reserverade platser och osäkra gratispåståenden.
  if (profile === "car") {
    if (isDisabledStreet || isMcOnly) return false;
    if (resolvePriceNow(place).status === "free_unverified" && category !== "garage" && category !== "ev") return false;
  } else if (profile === "ev") {
    if (isDisabledStreet || isMcOnly) return false;
  } else if (profile === "mc") {
    if (isDisabledStreet) return false;
  } else if (profile === "disabled") {
    if (isMcOnly) return false;
  }
  return true;
}

function matchesCategoryStrict(place: ParkingPlace, criteria: FilterCriteria): boolean {
  const { category } = criteria;
  if (category === "all") return true;
  const ev = hasEvCharging(place);
  const garage = place.kind === "garage";
  const hasDisabled = (place.disabledSpaces ?? 0) > 0;
  const hasMc = (place.mcSpaces ?? 0) > 0;
  if (category === "free") {
    if (isReservedDisabledPlace(place) || isReservedMcPlace(place)) return false;
    if (isEvOnlyPlace(place)) return false;
    const price = resolvePriceNow(place, criteria.now ?? new Date());
    if (criteria.vehicleProfile === "car" && price.status === "free_unverified") return false;
    return price.status === "free_verified" || price.status === "free_unverified";
  }
  if (category === "garage") {
    return garage;
  }
  if (category === "street") {
    // Ren gatuparkering – laddstationer, garage och reserverade PRH-/MC-platser har egna val.
    return place.kind === "street" && !ev && !isReservedDisabledPlace(place) && !isReservedMcPlace(place);
  }
  if (category === "disabled") {
    return isReservedDisabledPlace(place) && !garage && !ev;
  }
  if (category === "mc") {
    return isReservedMcPlace(place) && !garage && !ev;
  }
  if (category === "ev") {
    return ev;
  }
  if (category === "resident") {
    return criteria.isResidentPlace(place) && !hasDisabled && !hasMc && !garage && !ev && !isResidentOnlyLabel(place);
  }
  // Taxa 1–5 är gatutaxor. Garage har egen garageavgift och hör inte hit.
  return !garage && place.tariff === category;
}

export function filterPlacesSingleSource(places: ParkingPlace[], criteria: FilterCriteria): ParkingPlace[] {
  const now = criteria.now ?? new Date();
  return places.filter((place) => {
    if (place.accessRestricted && !criteria.includeRestricted) return false;
    if (criteria.limitToArea && criteria.areaScope) {
      const scopeBounds = criteria.areaScope.bounds;
      if (scopeBounds) {
        // Exakt kartvy: samma rektangel som kartan visar, inte en cirkel runt mitten.
        if (place.lat < scopeBounds.south || place.lat > scopeBounds.north || place.lng < scopeBounds.west || place.lng > scopeBounds.east) {
          return false;
        }
      } else if (distanceKm(criteria.areaScope.center, [place.lat, place.lng]) > criteria.areaScope.radiusKm) {
        return false;
      }
    }
    if (!matchesProfileAccess(place, criteria.vehicleProfile, criteria.category)) return false;
    if (!matchesCategoryStrict(place, criteria)) return false;
    if (criteria.freeOnly) {
      // Gratis + Elbil: platsen ska ha laddning (kategorin Elbil garanterar det)
      // och vara gratis just nu, ha gratis laddning eller laddning som ingår i
      // parkeringsavgiften. Motstridiga priskällor räknas aldrig som gratis, och
      // osäker OSM-gratis parkering döljs för Bilprofilen precis som i Gratis.
      if (!hasEvCharging(place)) return false;
      const price = resolvePriceNow(place, now);
      if (price.priceUncertain) return false;
      const freeParkingNow = price.status === "free_verified"
        || (price.status === "free_unverified" && criteria.vehicleProfile !== "car");
      if (!freeParkingNow && !price.evPriceFree && !price.evPriceIncluded) return false;
    }
    if (criteria.cleaningSoonOnly && !criteria.isCleaningSoon(place)) return false;
    if (criteria.category === "resident" && criteria.residentDistrict !== "all") {
      const areaLower = `${place.area} ${place.address} ${place.name}`.toLowerCase();
      if (!areaLower.includes(criteria.residentDistrict.toLowerCase())) return false;
    }
    if (criteria.category === "ev") {
      if (criteria.evFreeOnly) {
        const price = resolvePriceNow(place, now);
        // "Gratis laddning" tar med både helt gratis laddning och laddning som ingår i parkeringsavgiften.
        if (!price.evPriceFree && !price.evPriceIncluded) return false;
      }
      if (criteria.evMinPower > 0 && maxPowerKw(place.evConnections, place.evMaxKw) < criteria.evMinPower) return false;
      if (criteria.evConnector !== "all") {
        const connections = place.evConnections ?? [];
        const hasMatch = connections.some((c) => normalizeEvConnectorGroup(c.type) === criteria.evConnector);
        if (!hasMatch) return false;
      }
      if (criteria.evOperator !== "all") {
        const opLower = (place.operator ?? place.name).toLowerCase();
        if (!opLower.includes(criteria.evOperator.toLowerCase())) return false;
      }
    }
    return true;
  });
}

export function emptyFilterExplanation(criteria: FilterCriteria, english: boolean): string {
  if (criteria.freeOnly && criteria.category === "ev") {
    return english
      ? "No places here are free right now with EV charging, free charging or charging included in the parking fee. Remove the Free chip to see all chargers."
      : "Inga platser här är gratis just nu med laddning, gratis laddning eller laddning som ingår i parkeringsavgiften. Ta bort Gratis-chipet för att se alla laddare.";
  }
  if (criteria.category === "garage" && criteria.cleaningSoonOnly) {
    return english
      ? "Garages do not have street-cleaning hours — street cleaning only applies to street parking."
      : "Inga garage har städnatt – gatusopning gäller endast gatuparkering.";
  }
  if (criteria.category === "ev" && criteria.evFreeOnly && criteria.evMinPower === 0 && criteria.evConnector === "all" && criteria.evOperator === "all") {
    return english
      ? "No chargers with free charging or charging included in the parking fee in this selection. Note that \"Included in parking fee\" still requires paying for parking, and most chargers lack price data in the source."
      : "Inga laddare med gratis laddning eller laddning som ingår i parkeringsavgiften i detta urval. \"Ingår i parkeringsavgiften\" kräver fortfarande p-avgift, och de flesta laddare saknar prisuppgift i källan.";
  }
  if (criteria.category === "ev" && (criteria.evMinPower > 0 || criteria.evConnector !== "all" || criteria.evFreeOnly || criteria.evOperator !== "all")) {
    return english
      ? "No public chargers match all active EV filters here. Remove a filter chip or load a wider map view."
      : "Inga publika laddare matchar alla aktiva laddfilter här. Ta bort ett filterchip eller hämta en större kartvy.";
  }
  if (criteria.cleaningSoonOnly) {
    return english
      ? "No places with upcoming street cleaning within 24 hours in this selection."
      : "Inga platser med städtid inom 24 timmar hittades i detta urval.";
  }
  return english
    ? "No parking places match the active filters. Try clearing a filter chip."
    : "Inga parkeringsplatser matchar de aktiva filtren. Prova att ta bort ett filterchip.";
}
