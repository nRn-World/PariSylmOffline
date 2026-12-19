// Unified deduplicering, källprioritet och priskonfliktsdetektion för alla kategorier.
// Fysisk identitet bygger på normaliserat namn, adress/gata, typ och koordinater.
import { distanceKm, type ParkingPlace, type TariffId } from "./data";
import { maxPowerKw, mergeEvConnectionLists } from "./ev-grouping";

const SOURCE_PRIORITY: Record<ParkingPlace["source"], number> = {
  "stockholm-open-data": 6,
  api: 5,
  local: 4,
  ocm: 3,
  nobil: 2,
  "osm-disabled": 2,
  "osm-ev": 1,
  osm: 1,
};

const SOURCE_LABELS: Record<ParkingPlace["source"], string> = {
  "stockholm-open-data": "Stockholms stad",
  api: "Stockholm Parkering",
  local: "ParkiSthlm kuraterad",
  ocm: "Open Charge Map",
  nobil: "NOBIL",
  "osm-disabled": "OpenStreetMap",
  "osm-ev": "OpenStreetMap",
  osm: "OpenStreetMap",
};

export function sourceDisplayLabel(source: ParkingPlace["source"]): string {
  return SOURCE_LABELS[source] ?? source;
}

function fold(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

// Dubblettkontrollen körs på tiotusentals råa föreskriftsrader vid start. Samma gatunamn,
// adresser och normaliserade namn återkommer hela tiden, så rena strängfunktioner cachas.
const DEDUPE_NAME_CACHE = new Map<string, string>();
const MEANINGFUL_STREET_CACHE = new Map<string, string>();
const ADDRESS_IDENTITY_CACHE = new WeakMap<ParkingPlace, { street: string; number: string; key: string }>();
const RULE_SIGNATURE_CACHE = new WeakMap<ParkingPlace, string>();

function normalizeForDedupe(value: string): string {
  const cached = DEDUPE_NAME_CACHE.get(value);
  if (cached !== undefined) return cached;
  // Skiljetecken tas bort FÖRE ordfiltret så att "P-hus", "P hus" och "P/Hus" blir samma.
  const result = fold(value)
    .replace(/[/,._–—-]+/g, " ")
    .replace(/\b(p\s*hus|parkeringshus|parkeringsgarage|parkeringsanlaggning|garage|parkering|p\s*plats|parkeringsplats|laddstation|mood\s+stockholm)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  DEDUPE_NAME_CACHE.set(value, result);
  return result;
}

function normalizeStreetForDedupe(address: string): string {
  return fold(address)
    .replace(/^nara\s+/, "")
    .replace(/,.*$/, "")
    // Gatunamn jämförs utan husnummer så att samma gaturegel på samma gata
    // (t.ex. Heleneborgsgatan 1 och 12) blir en post.
    .replace(/\s+\d+\s*[a-z]?(?:\s*[-–]\s*\d+\s*[a-z]?)?$/, "")
    .replace(/\bgatan\b/g, "gata")
    .replace(/\s+/g, " ")
    .trim();
}

function meaningfulStreet(address: string): string {
  const cached = MEANINGFUL_STREET_CACHE.get(address);
  if (cached !== undefined) return cached;
  const street = normalizeStreetForDedupe(address);
  const result = !street || street.includes("adress saknas") || street.includes("address missing")
    ? ""
    : /^-?\d+(\.\d+)?,\s*-?\d+(\.\d+)?$/.test(street)
      ? ""
      : street;
  MEANINGFUL_STREET_CACHE.set(address, result);
  return result;
}

function normalizePriceText(value: string): string {
  return fold(value).replace(/\s+/g, " ").trim();
}

// Reserverade PRH-/MC-platser är gatuparkering enligt föreskrift. Ett garage eller en
// vanlig anläggning med några PRH-/MC-platser är ingen egen reserverad plats.
function isDisabledBucket(place: ParkingPlace): boolean {
  return place.kind === "street" && (place.disabledSpaces ?? 0) > 0;
}

function isMcBucket(place: ParkingPlace): boolean {
  return place.kind === "street" && (place.mcSpaces ?? 0) > 0;
}

function samePhysicalBucket(a: ParkingPlace, b: ParkingPlace): boolean {
  // Reserverade PRH-/MC-platser är egna fysiska platser och får aldrig slås ihop
  // med en vanlig gatuparkering eller laddstation.
  if (isDisabledBucket(a) || isDisabledBucket(b) || isMcBucket(a) || isMcBucket(b)) {
    return isDisabledBucket(a) === isDisabledBucket(b) && isMcBucket(a) === isMcBucket(b);
  }
  return true;
}

// Full adress med husnummer, t.ex. "klaraostrakyrkogata 4". Används när adressfältet
// saknar gata (OSM) men namnet är en adress, och för att olika stavningar ska matcha.
function addressIdentity(place: ParkingPlace): { street: string; number: string; key: string } {
  const cached = ADDRESS_IDENTITY_CACHE.get(place);
  if (cached) return cached;
  const candidates = [place.address, place.name];
  for (const raw of candidates) {
    if (!raw) continue;
    const folded = fold(raw)
      .replace(/^nara\s+/, "")
      .replace(/,.*$/, "")
      .replace(/[/–—-]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (!folded || folded.includes("adress saknas") || folded.includes("address missing")) continue;
    const match = /^(.*?\p{L})\s+(\d+[a-z]?)(?:\s|$)/u.exec(folded);
    if (!match) continue;
    const street = match[1].replace(/\s+/g, "").replace(/[^a-z0-9]/g, "").replace(/gatan$/, "gata");
    const number = match[2];
    if (street.length < 3) continue;
    const result = { street, number, key: `${street} ${number}` };
    ADDRESS_IDENTITY_CACHE.set(place, result);
    return result;
  }
  const empty = { street: "", number: "", key: "" };
  ADDRESS_IDENTITY_CACHE.set(place, empty);
  return empty;
}

function hasCharging(place: ParkingPlace): boolean {
  return Boolean(place.evCharging) || (place.evSpaces ?? 0) > 0 || (place.evConnections?.length ?? 0) > 0;
}

function ruleNoteSignature(note: string | undefined): string {
  // Föreskriftens dokumentnummer skiljer sig mellan segment även när regeln är
  // identisk (t.ex. Heleneborgsgatan), så det tas bort före jämförelsen.
  return normalizePriceText(note ?? "")
    .replace(/foreskrift:\s*[^·]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function ruleSignature(place: ParkingPlace): string {
  const cached = RULE_SIGNATURE_CACHE.get(place);
  if (cached !== undefined) return cached;
  const signature = [
    place.tariff ?? "",
    place.mcTariff ?? "",
    place.free ? "free" : "paid",
    normalizePriceText(place.priceText),
    normalizePriceText(place.serviceText ?? ""),
    ruleNoteSignature(place.note),
    place.maxMinutes ?? "",
  ].join("|");
  RULE_SIGNATURE_CACHE.set(place, signature);
  return signature;
}

function isDuplicateStreet(a: ParkingPlace, b: ParkingPlace, distKm: number): boolean {
  if (distKm > 3) return false;
  const streetA = meaningfulStreet(a.address);
  const streetB = meaningfulStreet(b.address);

  if (!streetA || !streetB || streetA !== streetB) {
    // Utan adress: slå ihop identiskt namn + identisk regel inom 350 m så att
    // t.ex. "Kungsholmen (adress saknas)" inte visas 4 gånger som dubblettkort.
    const nameA = normalizeForDedupe(a.name);
    const nameB = normalizeForDedupe(b.name);
    const bothMissingAddr = !streetA && !streetB;
    const maxMissingDist = bothMissingAddr ? 0.5 : 0.02;
    // Utan adress räcker namn + samma taxa/pris och samma typ. Föreskriftsnummer i noten
    // kan skilja mellan segment och ska inte skapa flera identiska "adress saknas"-kort.
    const sameRule = bothMissingAddr
      ? a.kind === b.kind && a.tariff === b.tariff && a.mcTariff === b.mcTariff && a.free === b.free
        && normalizePriceText(a.priceText) === normalizePriceText(b.priceText)
      : ruleSignature(a) === ruleSignature(b);
    const sameMissingAddress = bothMissingAddr
      && normalizePriceText(a.address) === normalizePriceText(b.address)
      && normalizePriceText(a.address).includes("adress saknas");
    return distKm <= maxMissingDist && Boolean(nameA) && (nameA === nameB || sameMissingAddress) && sameRule;
  }

  // Samma gata: en fysisk gata blir en post för bilar, en för PRH och en per MC-taxa.
  // Stadens delsträckor kan ha olika servicedatum, föreskriftsnummer eller taxa; då väljer
  // mergeCluster den taxan som täcker störst del av gatan så listan aldrig visar två
  // motsägelsefulla priser för samma gata.
  if (isDisabledBucket(a) || isDisabledBucket(b)) {
    return isDisabledBucket(a) && isDisabledBucket(b);
  }
  if (isMcBucket(a) || isMcBucket(b)) {
    // En MC-post per gata (även om delsträckorna har olika MC-taxa; dominant taxa väljs i mergeCluster).
    return isMcBucket(a) && isMcBucket(b);
  }
  return true;
}

function namesSimilar(a: string, b: string): boolean {
  if (!a || !b) return false;
  if (a === b) return true;
  return a.length >= 5 && b.length >= 5 && (a.includes(b) || b.includes(a));
}

function areDuplicates(a: ParkingPlace, b: ParkingPlace): boolean {
  if (!samePhysicalBucket(a, b)) return false;
  // Gatuparkering mot annan typ kan bara vara samma fysiska plats vid exakt samma
  // fulla gatuadress (gata + husnummer) inom 80 m. Kolla det först: då behövs varken
  // avståndsberäkning eller namntvätt för tusentals par i rutnätet.
  if ((a.kind === "street") !== (b.kind === "street")) {
    const idA = addressIdentity(a);
    const idB = addressIdentity(b);
    if (!idA.key || idA.key !== idB.key) return false;
    return distanceKm([a.lat, a.lng], [b.lat, b.lng]) <= 0.08;
  }
  const distKm = distanceKm([a.lat, a.lng], [b.lat, b.lng]);
  // Samma fulla gatuadress (gata + husnummer) är starkare identitet än avstånd när
  // en källa har en felaktig koordinat (t.ex. Torsgränd 30 i OCM mot NOBIL, eller
  // Birger Jarlsgatan 6 i OSM mot OCM). Gäller bara garage/laddplatser, aldrig gator.
  const exactIdA = addressIdentity(a);
  const exactIdB = addressIdentity(b);
  if (a.kind !== "street" && b.kind !== "street" && exactIdA.key && exactIdA.key === exactIdB.key
    && (hasCharging(a) || hasCharging(b) || a.kind === "garage" || b.kind === "garage") && distKm <= 3) {
    return true;
  }
  // Gatregler kan sträcka sig långt längs samma gata; isDuplicateStreet har egen gräns (3 km).
  const maxDistanceKm = a.kind === "street" && b.kind === "street" ? 3 : 0.6;
  if (distKm > maxDistanceKm) return false;

  if (a.kind === "street" && b.kind === "street") {
    return isDuplicateStreet(a, b, distKm);
  }

  const nameA = normalizeForDedupe(a.name);
  const nameB = normalizeForDedupe(b.name);
  const addrA = meaningfulStreet(a.address);
  const addrB = meaningfulStreet(b.address);
  const idA = addressIdentity(a);
  const idB = addressIdentity(b);
  const chargingA = hasCharging(a);
  const chargingB = hasCharging(b);

  // Gatuparkering (ofta utan husnummer) får aldrig smälta samman med ett garage
  // eller en laddstation och därmed få garagepris/garageetikett. Bara exakt
  // samma fulla gatuadress (gata + husnummer) kan vara samma fysiska plats.
  if (a.kind === "street" || b.kind === "street") {
    return Boolean(idA.key && idA.key === idB.key && distKm <= 0.08);
  }

  // Samma fulla adress (gata + husnummer) även när namn, källa eller typ skiljer:
  // t.ex. "Klara Östra Kyrkogata 4" i OSM mot "Brunkebergsfaret-Stena" i API,
  // två stavningar av Birger Jarlsgatan 6, och lokala platshållare mot API/OCM
  // (Norra Latin, Citygaraget). Koordinaterna kan skilja några hundra meter mellan källor.
  if (idA.key && idA.key === idB.key) return true;

  // "Gallerian" och "Södra Gallerian" är olika anläggningar.
  // Riktning räknas bara som första ord i anläggningsnamnet (Södra Gallerian mot Gallerian),
  // inte som gatunamn (Klara Norra Kyrkogata 14).
  const dirA = /^(sodra|norra|vastra|ostra)\b/.exec(nameA)?.[1] ?? "";
  const dirB = /^(sodra|norra|vastra|ostra)\b/.exec(nameB)?.[1] ?? "";
  if (dirA !== dirB && (dirA || dirB) && (a.kind === "garage" || b.kind === "garage")) {
    return false;
  }

  const sameKind = a.kind === b.kind;
  const evBridge = (chargingA || chargingB) && distKm <= 0.05;

  if (namesSimilar(nameA, nameB)) {
    // Samma garage kan ha ingångar/koordinater några hundra meter isär mellan källor
    // (t.ex. Odenplansgaraget lokalt och i OSM). Långa distinkta namn får matcha upp till 320 m.
    const minNameLength = Math.min(nameA.length, nameB.length);
    // Två garage med exakt samma normaliserade namn (t.ex. "Viking P-Hus" i API och NOBIL)
    // kan ligga några hundra meter isär när källorna mätt från olika entréer.
    const sameGarageName = a.kind === "garage" && b.kind === "garage" && nameA === nameB && minNameLength >= 6;
    const maxNameDistance = sameKind
      ? a.kind === "garage" && minNameLength >= 6
        ? (sameGarageName ? 0.6 : 0.32)
        : 0.22
      : 0.12;
    if (distKm <= maxNameDistance) return true;
    // P-hus i API/OCM och samma anläggning i OSM kan ha olika klassning.
    if (evBridge && distKm <= 0.12) return true;
  }

  // Samma adress och samma typ inom 60 m (t.ex. två stavningar av samma namn).
  if (addrA && addrB && addrA === addrB && sameKind && distKm <= 0.06) return true;

  // Laddstation i samma garage/samma gatuadress (t.ex. "Zenit" i OSM och
  // "Klara Norra Kyrkogata 14" i OCM/NOBIL) blir en fysisk plats.
  if (chargingA !== chargingB && (a.kind === "garage" || b.kind === "garage") && distKm <= 0.025) {
    if ((addrA && addrA === addrB) || (idA.street && idA.street === idB.street)) return true;
  }

  // Två laddstationer på samma gatuadress (t.ex. OSM och OCM för samma E.ON-station).
  if (chargingA && chargingB && distKm <= 0.08) {
    if ((addrA && addrA === addrB) || (idA.key && idA.key === idB.key)) return true;
  }

  // Mycket nära samma punkt och samma typ räknas som samma fysiska plats.
  if (sameKind && distKm <= 0.02) return true;

  // Laddstationer på samma punkt med samma eller mycket nära namn.
  if (evBridge && chargingA && chargingB && distKm <= 0.015) return true;

  return false;
}

function completenessScore(place: ParkingPlace): number {
  let score = SOURCE_PRIORITY[place.source] * 100;
  if (place.kind === "garage") score += 20;
  if (place.tariff || place.mcTariff) score += 12;
  if (place.spaces) score += 6;
  if (place.evConnections?.length) score += 8;
  if (place.serviceText) score += 5;
  if (place.operator) score += 3;
  if (place.priceText && !/okänt|ej rapporterat|saknas|ej verifierat|openstreetmap|^garageavgift$/i.test(place.priceText.trim())) score += 10;
  if (place.visitorPrices?.length) score += 8;
  return score;
}

function concretePriceLabel(place: ParkingPlace): string {
  if (place.free) return "Gratis";
  // Ett garage ärver aldrig gatans taxa, så en lokal garageplatshållares taxa är inget pris.
  if (place.kind === "garage") {
    const rawGarage = (place.priceText ?? "").trim();
    if (!rawGarage || /okänt|ej rapporterat|saknas|ej verifierat|enligt openstreetmap|^garageavgift$/i.test(rawGarage)) return "";
    return normalizePriceText(rawGarage);
  }
  if (place.tariff) {
    const resident = /\bboende\b/i.test(place.priceText) ? " · boende" : "";
    return `Taxa ${place.tariff}${resident}`;
  }
  if (place.mcTariff) return `Taxa ${place.mcTariff}`;
  const raw = place.priceText.trim();
  if (!raw || /okänt|ej rapporterat|saknas|ej verifierat|avgift enligt openstreetmap|pris ej|taxa ej|^garageavgift$/i.test(raw)) return "";
  return normalizePriceText(raw);
}

export function canonicalOperatorName(raw: string): string {
  const value = raw.trim().replace(/\s+/g, " ");
  if (/^q[\s-]?park\b/i.test(value)) return value.replace(/^q[\s-]?park\b/i, "Q-Park");
  if (/^aimo\s*park\b/i.test(value)) return value.replace(/^aimo\s*park\b/i, "Aimo Park");
  if (/^stockholm\s*parkering(\s*ab)?$/i.test(value)) return "Stockholm Parkering";
  return value;
}

function mergeCluster(cluster: ParkingPlace[]): ParkingPlace {
  // En lokal platshållare för ett garage får aldrig slå ut en riktig garagekälla (API/OCM/NOBIL)
  // och därmed dölja garagets verkliga pris.
  const hasRealGarageSource = cluster.some((place) =>
    place.kind !== "street" && place.source !== "local" && place.source !== "osm" && place.source !== "osm-ev" && place.source !== "osm-disabled",
  );
  const sorted = [...cluster].sort((a, b) => {
    const penaltyA = hasRealGarageSource && a.source === "local" ? 500 : 0;
    const penaltyB = hasRealGarageSource && b.source === "local" ? 500 : 0;
    return (completenessScore(b) - penaltyB) - (completenessScore(a) - penaltyA);
  });
  const top = sorted[0];
  const winner: ParkingPlace = {
    ...top,
    operator: top.operator ? canonicalOperatorName(top.operator) : undefined,
    sourceLabel: top.sourceLabel ?? sourceDisplayLabel(top.source),
    evConnections: top.evConnections ? [...top.evConnections] : undefined,
    visitorPrices: top.visitorPrices ? [...top.visitorPrices] : undefined,
  };

  // Flera källor kan ha samma gatuadress men en felaktig koordinat (t.ex. Torsgränd 30 i OCM
  // mot sex NOBIL-poster på rätt plats). Välj den koordinat som flest poster stöder när
  // spridningen är stor; annars behåll vinnarens koordinat.
  if (winner.kind !== "street" && cluster.length > 1) {
    const support = (candidate: ParkingPlace) =>
      cluster.filter((other) => other.kind !== "street" && distanceKm([candidate.lat, candidate.lng], [other.lat, other.lng]) <= 0.075).length;
    const winnerSupport = support(winner);
    const best = [...cluster]
      .filter((place) => place.kind !== "street")
      .sort((a, b) => support(b) - support(a) || SOURCE_PRIORITY[b.source] - SOURCE_PRIORITY[a.source])[0];
    if (best && support(best) > winnerSupport && support(best) >= 2
      && distanceKm([winner.lat, winner.lng], [best.lat, best.lng]) > 0.075) {
      winner.lat = best.lat;
      winner.lng = best.lng;
    }
  }

  // Flera föreskriftssträckor på samma gata kan ha olika taxa. Behåll vinnarens egen
  // taxa/pris (den första sträckan) i stället för att skriva över den med gatans vanligaste
  // taxa – annars kan en T1-sträcka söder om Kungsgatan felaktigt bli gratis T3 på natten.
  // Flagga i stället konflikten så att priset aldrig visas som gratis vid motstridiga källor.
  if (winner.kind === "street" && !(winner.disabledSpaces ?? 0) && !(winner.mcSpaces ?? 0)) {
    const byTariff = new Map<string, { tariff: TariffId | null; free: boolean; sample: ParkingPlace }>();
    for (const place of sorted) {
      if ((place.disabledSpaces ?? 0) > 0 || (place.mcSpaces ?? 0) > 0) continue;
      const key = `${place.tariff ?? "none"}|${place.free ? "free" : "paid"}`;
      if (!byTariff.has(key)) byTariff.set(key, { tariff: place.tariff, free: place.free, sample: place });
    }
    if (byTariff.size > 1) {
      const tariffLabel = (entry: { tariff: TariffId | null; free: boolean; sample: ParkingPlace }) =>
        entry.tariff
          ? `Taxa ${entry.tariff}`
          : entry.free || /avgiftsfri|gratis/i.test(entry.sample.priceText)
            ? "Gratis"
            : "Annan taxa";
      const winnerKey = `${winner.tariff ?? "none"}|${winner.free ? "free" : "paid"}`;
      const winnerLabel = tariffLabel(byTariff.get(winnerKey) ?? { tariff: winner.tariff, free: winner.free, sample: winner });
      winner.priceConflict = {
        winnerPrice: winnerLabel,
        otherSources: [...byTariff.entries()]
          .filter(([key]) => key !== winnerKey)
          .map(([, entry]) => ({ source: "Stockholms stad", price: tariffLabel(entry) as string })),
      };
    }
  }

  // MC-poster på samma gata kan ha olika MC-taxa på olika delsträckor. Välj den taxa
  // som täcker störst del av gatan så det bara finns en MC-rad per gata.
  if (winner.kind === "street" && (winner.mcSpaces ?? 0) > 0) {
    const weight = (place: ParkingPlace) => Math.max(1, place.positions?.length ?? 1);
    const byMc = new Map<string, { mcTariff: ParkingPlace["mcTariff"]; weight: number; sample: ParkingPlace }>();
    for (const place of sorted) {
      if ((place.mcSpaces ?? 0) <= 0) continue;
      const key = String(place.mcTariff ?? "none");
      const entry = byMc.get(key);
      if (entry) entry.weight += weight(place);
      else byMc.set(key, { mcTariff: place.mcTariff, weight: weight(place), sample: place });
    }
    const dominantMc = [...byMc.values()].sort((a, b) => b.weight - a.weight)[0];
    if (dominantMc) {
      winner.mcTariff = dominantMc.mcTariff;
      winner.priceText = dominantMc.sample.priceText;
      winner.note = dominantMc.sample.note ?? winner.note;
    }
  }

  const priceConflicts: Array<{ source: string; price: string }> = [];
  const connectionLists: Array<typeof winner.evConnections> = [winner.evConnections];
  const winnerPrice = concretePriceLabel(winner);
  const seenPriceLabels = new Set<string>();

  for (let i = 1; i < sorted.length; i += 1) {
    const other = sorted[i];
    // OSM-garages kapacitet kan avse hela kvarteret och är inte verifierad – låt den
    // aldrig ersätta en saknad kapacitet på en garagepost från högre prioriterad källa.
    if (!winner.spaces && other.spaces && !(other.source === "osm" && (winner.kind === "garage" || other.kind === "garage"))) winner.spaces = other.spaces;
    if (other.kind === "garage" && winner.kind !== "garage") winner.kind = "garage";
    if (winner.availableSpaces === undefined && other.availableSpaces !== undefined) winner.availableSpaces = other.availableSpaces;
    if (!winner.disabledSpaces && other.disabledSpaces) winner.disabledSpaces = other.disabledSpaces;
    if (!winner.mcSpaces && other.mcSpaces) winner.mcSpaces = other.mcSpaces;
    if (!winner.evSpaces && other.evSpaces) winner.evSpaces = other.evSpaces;
    if (other.evCharging) winner.evCharging = true;
    if (!winner.evMaxKw && other.evMaxKw) winner.evMaxKw = other.evMaxKw;
    if (!winner.evStatusText && other.evStatusText) winner.evStatusText = other.evStatusText;
    if (!winner.evUsageCost && other.evUsageCost) winner.evUsageCost = other.evUsageCost;
    if (!winner.evPriceText && other.evPriceText) winner.evPriceText = other.evPriceText;
    if (!winner.operator && other.operator) winner.operator = canonicalOperatorName(other.operator);
    if (!winner.serviceText && other.serviceText) winner.serviceText = other.serviceText;
    if (!winner.maxMinutes && other.maxMinutes) winner.maxMinutes = other.maxMinutes;
    if (!winner.maxHeightM && other.maxHeightM) winner.maxHeightM = other.maxHeightM;
    if (!winner.zoneCode && other.zoneCode && !winner.facilityNumber && !other.facilityNumber) winner.zoneCode = other.zoneCode;
    if (!winner.facilityUrl && other.facilityUrl && other.source === winner.source) winner.facilityUrl = other.facilityUrl;
    // Anläggningsnummer är bara giltigt från samma källa – annars kan ett närliggande garage få fel nummer.
    if (!winner.facilityNumber && other.facilityNumber && other.source === winner.source) winner.facilityNumber = other.facilityNumber;
    if (!winner.updatedAt && other.updatedAt) winner.updatedAt = other.updatedAt;
    if (!winner.paymentTags?.length && other.paymentTags?.length) winner.paymentTags = [...other.paymentTags];
    if (!winner.visitorPrices?.length && other.visitorPrices?.length) winner.visitorPrices = [...other.visitorPrices];
    // Tariff och priceText ärvs ALDRIG från en annan källa: vinnarens pris gäller.
    if (other.evConnections?.length) connectionLists.push(other.evConnections);
    if (winner.free && other.free && SOURCE_PRIORITY[other.source] >= 4) winner.verifiedFree = true;

    // Gaturegler har redan en ren taxa/Gratis-konflikt från tariffsammanfogningen ovan.
    // Lokala platshållare är ingen oberoende prisuppgift och ska inte skapa falska konflikter.
    if (winner.kind === "street") continue;
    const otherPrice = concretePriceLabel(other);
    if (winnerPrice && otherPrice && normalizePriceText(winnerPrice) !== normalizePriceText(otherPrice)) {
      const key = `${sourceDisplayLabel(other.source)}:${otherPrice}`;
      if (!seenPriceLabels.has(key)) {
        seenPriceLabels.add(key);
        priceConflicts.push({ source: sourceDisplayLabel(other.source), price: other.priceText || otherPrice });
      }
    }
  }

  const mergedConnections = mergeEvConnectionLists(connectionLists);
  if (mergedConnections.length > 0) {
    winner.evConnections = mergedConnections;
    winner.evMaxKw = maxPowerKw(winner.evConnections, winner.evMaxKw);
    const knownCount = mergedConnections.reduce((acc, c) => acc + (c.quantityUnknown ? 0 : c.quantity), 0);
    winner.evSpaces = knownCount > 0 ? knownCount : undefined;
  } else if (winner.source === "nobil" || winner.source === "ocm") {
    // Aggregerade fält är inga verifierade uttagsantal.
    winner.evSpaces = undefined;
  }
  if (priceConflicts.length > 0) {
    const mergedOthers = [...(winner.priceConflict?.otherSources ?? []), ...priceConflicts];
    const seenOthers = new Set<string>();
    winner.priceConflict = {
      winnerPrice: winner.priceConflict?.winnerPrice ?? (winner.priceText || winnerPrice),
      otherSources: mergedOthers.filter((entry) => {
        const key = `${entry.source}:${entry.price}`;
        if (seenOthers.has(key)) return false;
        seenOthers.add(key);
        return true;
      }),
    };
  }
  return winner;
}

export function dedupePlacesUnified(places: ParkingPlace[]): ParkingPlace[] {
  if (places.length === 0) return [];

  // Rymliga rutnät (ca 500 m) så att samma gaturegel kan klustras över hela gatan
  // och kedjor (A–B, B–C) ger ett enda kluster via union-find.
  const CELL = 0.005;
  const buckets = new Map<string, number[]>();
  const cellKeys: string[] = [];
  places.forEach((place, index) => {
    const key = `${Math.floor(place.lat / CELL)}:${Math.floor(place.lng / CELL)}`;
    cellKeys.push(key);
    const list = buckets.get(key) ?? [];
    list.push(index);
    buckets.set(key, list);
  });

  const parent = places.map((_, index) => index);
  const find = (x: number): number => {
    let root = x;
    while (parent[root] !== root) root = parent[root];
    let current = x;
    while (parent[current] !== current) {
      const next = parent[current];
      parent[current] = root;
      current = next;
    }
    return root;
  };
  const union = (a: number, b: number) => {
    const rootA = find(a);
    const rootB = find(b);
    if (rootA !== rootB) parent[rootB] = rootA;
  };

  // Gator behandlas per gatunamn så att långa gator (t.ex. Folkungagatan) får en post
  // även när delsträckorna ligger längre isär än rutnätets grannceller. PRH, MC och
  // vanlig biltaxa är egna korger eftersom reserverade platser aldrig slås ihop med bil.
  const streetBuckets = new Map<string, number[]>();
  const streetKeyByIndex: string[] = new Array(places.length).fill("");
  places.forEach((place, index) => {
    if (place.kind !== "street") return;
    const street = meaningfulStreet(place.address);
    streetKeyByIndex[index] = street;
    if (!street) return;
    const bucket = isDisabledBucket(place) ? "prh" : isMcBucket(place) ? "mc" : "car";
    const key = `${street}|${bucket}`;
    const list = streetBuckets.get(key) ?? [];
    list.push(index);
    streetBuckets.set(key, list);
  });
  for (const list of streetBuckets.values()) {
    if (list.length < 2) continue;
    // Alla i korgen har samma gatunamn och samma reserveringstyp, så areDuplicates
    // säger ja så länge avståndet är högst 3 km. Ryms hela korgen inom 3 km kan alla
    // slås ihop direkt i stället för med O(n²) par (föreskrifterna har tusentals segment).
    let minLat = Infinity, maxLat = -Infinity, minLng = Infinity, maxLng = -Infinity;
    for (const i of list) {
      const place = places[i];
      if (place.lat < minLat) minLat = place.lat;
      if (place.lat > maxLat) maxLat = place.lat;
      if (place.lng < minLng) minLng = place.lng;
      if (place.lng > maxLng) maxLng = place.lng;
    }
    // Övre gräns för diagonalen (57 km per longitudgrad vid Stockholms breddgrad).
    const diagonalKm = Math.hypot((maxLat - minLat) * 111.5, (maxLng - minLng) * 57);
    if (diagonalKm <= 3) {
      const first = list[0];
      for (let x = 1; x < list.length; x += 1) union(first, list[x]);
      continue;
    }
    for (let x = 0; x < list.length; x += 1) {
      for (let y = x + 1; y < list.length; y += 1) {
        if (find(list[x]) === find(list[y])) continue;
        if (areDuplicates(places[list[x]], places[list[y]])) union(list[x], list[y]);
      }
    }
  }

  // Gatuplatser på olika gator kan bara slås ihop om de har samma normaliserade namn,
  // samma regel och ligger inom 20 m. Bucketa per namn + reserveringstyp och jämför bara
  // par i samma fina ruta (ca 50 m) i stället för att köra alla gatupar mot varandra i
  // granncellerna – annars blir starten långsam av de tusentals föreskriftssegmenten.
  const crossStreetBuckets = new Map<string, number[]>();
  places.forEach((place, index) => {
    if (place.kind !== "street" || !streetKeyByIndex[index]) return;
    const name = normalizeForDedupe(place.name);
    if (!name) return;
    const bucket = isDisabledBucket(place) ? "prh" : isMcBucket(place) ? "mc" : "car";
    const key = `${name}|${bucket}`;
    const list = crossStreetBuckets.get(key) ?? [];
    list.push(index);
    crossStreetBuckets.set(key, list);
  });
  const CROSS_CELL = 0.0005;
  for (const list of crossStreetBuckets.values()) {
    if (list.length < 2) continue;
    const cellMap = new Map<string, number[]>();
    for (const idx of list) {
      const place = places[idx];
      const key = `${Math.floor(place.lat / CROSS_CELL)}:${Math.floor(place.lng / CROSS_CELL)}`;
      const cell = cellMap.get(key) ?? [];
      cell.push(idx);
      cellMap.set(key, cell);
    }
    for (const idx of list) {
      const place = places[idx];
      const latIdx = Math.floor(place.lat / CROSS_CELL);
      const lngIdx = Math.floor(place.lng / CROSS_CELL);
      for (let dLat = -1; dLat <= 1; dLat += 1) {
        for (let dLng = -1; dLng <= 1; dLng += 1) {
          const candidates = cellMap.get(`${latIdx + dLat}:${lngIdx + dLng}`);
          if (!candidates) continue;
          for (const j of candidates) {
            if (j <= idx) continue;
            if (streetKeyByIndex[j] === streetKeyByIndex[idx]) continue;
            if (find(idx) === find(j)) continue;
            if (ruleSignature(place) !== ruleSignature(places[j])) continue;
            if (distanceKm([place.lat, place.lng], [places[j].lat, places[j].lng]) <= 0.02) union(idx, j);
          }
        }
      }
    }
  }

  // Samma fulla adress (gata + husnummer) kan ligga upp till 0,6 km isär mellan källor
  // (t.ex. lokala platshållare mot API/OCM). Adressnyckeln hittar dem utan tätare rutnät.
  const addressBuckets = new Map<string, number[]>();
  places.forEach((place, index) => {
    if (place.kind === "street") return;
    const key = addressIdentity(place).key;
    if (!key) return;
    const list = addressBuckets.get(key) ?? [];
    list.push(index);
    addressBuckets.set(key, list);
  });
  for (const list of addressBuckets.values()) {
    if (list.length < 2) continue;
    for (let x = 0; x < list.length; x += 1) {
      for (let y = x + 1; y < list.length; y += 1) {
        if (find(list[x]) === find(list[y])) continue;
        if (areDuplicates(places[list[x]], places[list[y]])) union(list[x], list[y]);
      }
    }
  }

  for (let i = 0; i < places.length; i += 1) {
    const place = places[i];
    const latIdx = Math.floor(place.lat / CELL);
    const lngIdx = Math.floor(place.lng / CELL);
    for (let dLat = -1; dLat <= 1; dLat += 1) {
      for (let dLng = -1; dLng <= 1; dLng += 1) {
        const candidates = buckets.get(`${latIdx + dLat}:${lngIdx + dLng}`);
        if (!candidates) continue;
        for (const j of candidates) {
          if (j <= i) continue;
          if (find(i) === find(j)) continue;
          // Gatuplatser med egna gatunamn är redan hanterade per gata och i
          // crossStreetBuckets ovan; här återstår bara par där någon saknar gatunamn.
          if (place.kind === "street" && places[j].kind === "street" && streetKeyByIndex[i] && streetKeyByIndex[j]) continue;
          if (areDuplicates(place, places[j])) union(i, j);
        }
      }
    }
  }

  const clusters = new Map<number, ParkingPlace[]>();
  for (let i = 0; i < places.length; i += 1) {
    const root = find(i);
    const list = clusters.get(root) ?? [];
    list.push(places[i]);
    clusters.set(root, list);
  }

  const result: ParkingPlace[] = [];
  for (const cluster of clusters.values()) {
    if (cluster.length === 1) {
      const single = cluster[0];
      result.push({ ...single, sourceLabel: single.sourceLabel ?? sourceDisplayLabel(single.source) });
    } else {
      result.push(mergeCluster(cluster));
    }
  }
  return result;
}
