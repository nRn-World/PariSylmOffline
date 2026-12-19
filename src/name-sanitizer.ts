// Rengör och normaliserar platsnamn, adresser, skräppost och åtkomstbegränsningar.
import type { ParkingKind } from "./data";

const JUNK_EXACT = /^(test|epspot\s*test|area\s*code\s*\d+|park|parking|parkering|parkeringsgarage|p-plats|[0-9a-z])$/i;
const COORD_ADDRESS_RE = /^-?\d{1,2}\.\d{3,}\s*,\s*-?\d{1,3}\.\d{3,}$/;
const RESTRICTED_NAME_RE = /\b(brf|bostadsr[äa]ttsf[öo]rening|samf[äa]llighet|endast\s+(?:boende|g[äa]ster|personal|kunder|medlemmar)|hotellg[äa]ster|privat\s+parkering|private)\b/i;

export function isTestOrJunkPlace(name: string, operator?: string): boolean {
  const cleanName = name.trim();
  const cleanOp = (operator ?? "").trim();
  if (/^(test|epspot\s*test)$/i.test(cleanName)) return true;
  if (/^[0-9a-z]$/i.test(cleanName) && (!cleanOp || /^[0-9a-z]$/i.test(cleanOp))) return true;
  // Kända skräpposter i ladddata och generiska kartnamn utan värde för användaren.
  if (/^(gröna lunds tivoli|grona lunds tivoli|grånd|gränd|grand|parkering \d+|parking \d+|caverion nyköping|garage i stockholm|garage \d+|garage|\d+\s+cars approx\.?)$/i.test(cleanName)) return true;
  return false;
}

// NOBIL (och några andra öppna källor) lägger ett internt anläggningsnummer efter namnet,
// t.ex. "Vallgossen garage 105192" eller "Magasin 2, 205351". Numret är ingen del av
// platsens namn och tas bort innan namnet visas.
export function stripFacilityCode(name: string): string {
  return name.replace(/,?\s+\d{5,6}\s*$/, "").trim();
}

export function isRestrictedAccessText(text: string): boolean {
  return RESTRICTED_NAME_RE.test(text);
}

export function isForbiddenOfficialRule(placeType: string): boolean {
  const lower = placeType.trim().toLowerCase();
  if (!lower) return false;
  if (/f[öo]rbud|stoppf[öo]rbud|cykel|buss|utryckning|lastbil|skolskjuts|taxi/.test(lower)) return true;
  return false;
}

export function isUncertainOfficialTypeCode(placeType: string): boolean {
  return /^\d{1,2}$/.test(placeType.trim());
}

export function fixKnownTypos(raw: string): string {
  return raw
    .replace(/\bAPOCA\b/gi, "APCOA")
    .replace(/\bMilennium\b/gi, "Millennium")
    .replace(/\bBirger Jarls Gata\b/gi, "Birger Jarlsgatan")
    .replace(/\bQ[\s-]?park\b/gi, "Q-Park")
    .replace(/\bE\.?\s?On\b/gi, "E.ON")
    .replace(/\bDisabled Only\b/gi, "Endast rörelsehindrade")
    // Laddoperatörens interna stationskod hör inte hemma i platsnamnet.
    .replace(/\bJOLT\s+STO\d+\b/gi, "JOLT")
    // Open Charge Map skriver ut operatörens svenska bolagsnamn plus gatuadress.
    .replace(/^\s*Jolt Sweden\b.*$/i, "JOLT")
    // Anläggningarnas interna bokningsanteckningar hör inte hemma i gatuadressen.
    .replace(/\s*\((?:går|gar) ej att (?:förboka|boka|reservera)[^)]*\)/gi, "")
    // Engelska skräpnamn från OSM visas på svenska i stället för att läcka igenom.
    .replace(/\bOpen Air Station Car Park\b/gi, "Stationsparkering (markparkering)")
    .replace(/\bParking For Hospital Visitors\b/gi, "Parkering för sjukhusbesökare")
    .replace(/\b(\d+)\s+Cars Approx\.?,?\s*Pay (?:Parking|Parkering)\b/gi, "Avgiftsparkering, ca $1 platser")
    .replace(/^(\d+)\s+Cars Approx\.?$/i, "Avgiftsparkering, ca $1 platser")
    .replace(/\bCar Park\b/gi, "parkering")
    .replace(/\bparking\b/gi, "parkering")
    .replace(/(\d)A\s+(\d)V/g, "$1 A $2 V")
    .replace(/\b(\d+(?:[.,]\d+)?)A\b/g, "$1 A")
    .replace(/\b(\d+(?:[.,]\d+)?)V\b/g, "$1 V")
    .replace(/\s+/g, " ")
    .trim();
}

export function isRawCoordinateAddress(address: string): boolean {
  return COORD_ADDRESS_RE.test(address.trim());
}

// Gatumann i öppna data kan vara skrivna med liten begynnelsebokstav i varje ord
// ("Wollmar yxkullsgatan"). Adresser visas med versal i varje ord.
export function capitalizeAddressWords(value: string): string {
  return value.replace(/(^|[\s-])([a-zåäö])/g, (_match, prefix: string, letter: string) => `${prefix}${letter.toUpperCase()}`);
}

export function sanitizeAddress(
  rawAddress: string | undefined,
  area: string,
  english = false,
): string {
  const cleaned = fixKnownTypos(rawAddress ?? "");
  if (!cleaned || isRawCoordinateAddress(cleaned) || /^<adress saknas>$/i.test(cleaned)) {
    const fallbackArea = area.trim() || "Stockholm";
    return english
      ? `${fallbackArea} (address missing in map data)`
      : `${fallbackArea} (adress saknas i kartdata)`;
  }
  return capitalizeAddressWords(cleaned);
}

export function sanitizePlaceName(
  rawName: string | undefined,
  rawOperator: string | undefined,
  address: string,
  area: string,
  kind: ParkingKind,
  evSpaces?: number,
): string {
  const fixedName = fixKnownTypos(rawName ?? "");
  const fixedOp = fixKnownTypos(rawOperator ?? "");
  const cleanAddr = isRawCoordinateAddress(address) || /adress saknas|address missing/i.test(address) ? "" : address.trim();
  const streetPart = cleanAddr.split(",")[0]?.trim() ?? "";

  if (fixedName && !JUNK_EXACT.test(fixedName) && !isRawCoordinateAddress(fixedName)) {
    return fixedName;
  }
  if (fixedOp && !JUNK_EXACT.test(fixedOp)) {
    return streetPart ? `${fixedOp} · ${streetPart}` : fixedOp;
  }
  const baseLabel = (evSpaces ?? 0) > 0
    ? "Laddstation"
    : kind === "garage"
      ? "Garage"
      : "Parkering";
  if (streetPart) {
    return kind === "street" ? streetPart : `${baseLabel} · ${streetPart}`;
  }
  const safeArea = area.trim() || "Stockholm";
  return `${baseLabel} i ${safeArea}`;
}
