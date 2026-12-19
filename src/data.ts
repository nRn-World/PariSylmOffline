export type LatLng = [number, number];
export type TariffId = 1 | 2 | 3 | 4 | 5;
export type ParkingKind = "garage" | "street" | "surface";

export type PriceConflict = {
  winnerPrice: string;
  otherSources: Array<{ source: string; price: string }>;
};

export type ParkingPlace = {
  id: string;
  name: string;
  address: string;
  area: string;
  // För gatuföreskrifter där `name` är gatunamnet: den underliggande föreskriftstypen
  // (t.ex. "P-avgift endast besök") så att listan kan visa gatunamn som rubrik.
  typeLabel?: string;
  lat: number;
  lng: number;
  positions?: LatLng[];
  kind: ParkingKind;
  tariff: TariffId | null;
  mcTariff?: 11 | 12 | 13 | 14 | 15 | null;
  free: boolean;
  verifiedFree?: boolean;
  priceText: string;
  note: string;
  serviceText?: string;
  // längsta tillåtna parkeringstid i minuter (t.ex. P-skiva / 2-timmarsregel).
  // Används av P-skivetimern. Saknas när ingen maxtid rapporterats.
  maxMinutes?: number;
  maxHeightM?: number;
  zoneCode?: string;
  spaces?: number;
  availableSpaces?: number;
  disabledSpaces?: number;
  mcSpaces?: number;
  evSpaces?: number;
  evCharging?: boolean;
  evMaxKw?: number;
  evFree?: boolean;
  evStatusText?: string;
  // Rå pristext från OCM/OSM (t.ex. "SEK 4.95 kWh") så att den kan översättas till valt språk.
  evUsageCost?: string;
  // Laddpris från Stockholm Parkerings API (kWh-taxor), skilt från parkeringspriset.
  evPriceText?: string;
  // Besökspriser från API: timme, kväll, natt, dygn. Används av pris-just-nu-motorn.
  visitorPrices?: VisitorPrice[];
  evConnections?: EvConnection[];
  operator?: string;
  facilityNumber?: string;
  facilityUrl?: string;
  paymentTags?: string[];
  accessRestricted?: boolean;
  accessReason?: string;
  isResidentPermit?: boolean;
  sourceLabel?: string;
  updatedAt?: string;
  priceConflict?: PriceConflict;
  /** Sökbara alias från ihopkopplade källor (t.ex. laddplatsens gatuadress med husnummer). */
  aliases?: string[];
  /** Garagets öppettider i heltimmar, t.ex. 6–24. Används för att inte visa dagpris när garaget är stängt. */
  openingHours?: { openHour: number; closeHour: number };
  visitorIntervals?: Array<{ label: string; ratePerHour: number; startHour?: number; endHour?: number; days?: "weekday" | "weekend" | "all" }>;
  source: "local" | "osm" | "osm-disabled" | "osm-ev" | "api" | "ocm" | "nobil" | "stockholm-open-data";
};

export type VisitorPrice = {
  nameSv: string;
  nameEn: string;
  amount: number;
  unit: "hour" | "evening" | "night" | "day" | "fixed";
  startHour?: number;
  endHour?: number;
  days?: "weekday" | "weekend" | "all";
  activeText?: string;
};

export type EvConnection = {
  quantity: number;
  /** Sant när källan bara listar ett osäkert antal uttag (t.ex. parkeringsplatser med uttag). Då visas inget antal. */
  quantityUnknown?: boolean;
  powerKW: number;
  type: string;
  status: string;
  currentType: string;
  amps: number;
  voltage: number;
};

export type TaxArea = {
  id: string;
  tariff: TariffId;
  positions: LatLng[];
};

export type StreetSegment = {
  id: string;
  name: string;
  tariff: TariffId;
  positions: LatLng[];
};

export const STOCKHOLM_CENTER: LatLng = [59.3293, 18.0686];

// Officiella taxabeskrivningar från Stockholms stad (parkering.stockholm)
// Uppdaterade: Juli 2026
export const TARIFFS = {
  1: {
    color: "#3e9f9a",
    price: "55 kr/tim",
    shortHours: "Dygnet runt, alla dagar",
    hours: "55 kr/tim, dygnet runt, alla dagar inklusive lördagar, söndagar och helgdagar.",
    area: "Centrala city: öster om Klara sjö, söder om Kungsgatan, väster om Birger Jarlsgatan/Nybrokajen, norr om Norrström/Stallgatan.",
  },
  2: {
    color: "#ce4588",
    price: "31 kr/tim",
    shortHours: "Vardagar 07–21 / Dag före helg + helg 09–19",
    hours: "Vardagar (utom dag före sön/helgdag): 31 kr/tim 07–21, övrig tid 20 kr/tim. Vardag före sön/helgdag och sön/helgdag: 31 kr/tim 09–19, övrig tid 20 kr/tim. Avgift dygnet runt.",
    area: "Öster om Scheelegatan (Kungsholmen), söder om Tegnérgatan/Karlavägen, väster om Karlaplan/Narvavägen/Strandvägen, samt Blasieholmen, Gamla stan och Norr Mälarstrand till Kungsholms torg.",
  },
  3: {
    color: "#4e8fc4",
    price: "20 kr/tim",
    shortHours: "Vardagar 07–19 / Lördag 11–17",
    hours: "Vardagar (utom dag före sön/helgdag): 20 kr/tim 07–19. Vardag före sön/helgdag (t.ex. lördag): 15 kr/tim 11–17. Övrig tid: ingen avgift.",
    area: "Vasastan, Östermalm, Kungsholmen, Södermalm, Hammarby Sjöstad, Liljeholmen, Gullmarsplan och några gator i Kista.",
  },
  4: {
    color: "#805a97",
    price: "10 kr/tim",
    shortHours: "Vardagar 07–19 / Lördag 11–17",
    hours: "Vardagar (utom dag före sön/helgdag): 10 kr/tim 07–19. Vardag före sön/helgdag (t.ex. lördag): 10 kr/tim 11–17. Övrig tid: ingen avgift.",
    area: "Ekhagen, Traneberg, Stora Essingen, Midsommarkransen, Årsta, Enskede och Hammarbyhöjden.",
  },
  5: {
    color: "#d3725f",
    price: "5 kr/tim",
    shortHours: "Vardagar 07–19",
    hours: "Vardagar (utom dag före sön/helgdag): 5 kr/tim 07–19. Övrig tid (inkl. lördag, söndag och helgdag): ingen avgift.",
    area: "Riksby, Bromma, Hägersten och Bagarmossen.",
  },
} as const;

// Områdena följer stadens områdesbeskrivningar. Enskild skyltning på gatan gäller alltid.
export const TAX_STREETS: StreetSegment[] = [
  { id: "kungsgatan", name: "Kungsgatan", tariff: 1, positions: [[59.3358, 18.046], [59.3368, 18.064], [59.3374, 18.073]] },
  { id: "regeringsgatan", name: "Regeringsgatan", tariff: 1, positions: [[59.3297, 18.069], [59.338, 18.068]] },
  { id: "master-samuelsgatan", name: "Mäster Samuelsgatan", tariff: 1, positions: [[59.3342, 18.052], [59.335, 18.073]] },
  { id: "scheelegatan", name: "Scheelegatan", tariff: 2, positions: [[59.3261, 18.042], [59.3369, 18.038]] },
  { id: "tegnergatan", name: "Tegnergatan", tariff: 2, positions: [[59.3404, 18.048], [59.3405, 18.071]] },
  { id: "karlavagen", name: "Karlavägen", tariff: 2, positions: [[59.3403, 18.079], [59.3385, 18.102]] },
  { id: "norr-malarstrand", name: "Norr Mälarstrand", tariff: 2, positions: [[59.3241, 18.022], [59.327, 18.05]] },
  { id: "sankt-eriksgatan", name: "Sankt Eriksgatan", tariff: 3, positions: [[59.3214, 18.031], [59.3544, 18.038]] },
  { id: "odengatan", name: "Odengatan", tariff: 3, positions: [[59.3433, 18.034], [59.3452, 18.087]] },
  { id: "valhallavagen", name: "Valhallavägen", tariff: 3, positions: [[59.3464, 18.074], [59.35, 18.112]] },
  { id: "hornsgatan", name: "Hornsgatan", tariff: 3, positions: [[59.3174, 18.012], [59.3197, 18.072]] },
  { id: "ringvagen", name: "Ringvägen", tariff: 3, positions: [[59.3044, 18.026], [59.2958, 18.077], [59.304, 18.103]] },
  { id: "hammarby-alle", name: "Hammarby Allé", tariff: 3, positions: [[59.3011, 18.08], [59.3023, 18.127]] },
  { id: "gullmarsvagen", name: "Gullmarsvägen", tariff: 4, positions: [[59.297, 18.077], [59.2877, 18.088]] },
  { id: "arstavagen", name: "Årstavägen", tariff: 4, positions: [[59.2952, 18.027], [59.286, 18.061]] },
  { id: "tellusborgsvagen", name: "Tellusborgsvägen", tariff: 4, positions: [[59.3014, 17.999], [59.2974, 18.015]] },
  { id: "ulvsundavagen", name: "Ulvsundavägen", tariff: 5, positions: [[59.336, 17.968], [59.363, 17.961]] },
  { id: "sedelvagen", name: "Sedelvägen", tariff: 5, positions: [[59.2853, 17.965], [59.296, 17.974]] },
  { id: "lagavagen", name: "Lågavägen", tariff: 5, positions: [[59.2733, 18.117], [59.278, 18.131]] },
];

export const OFFLINE_BASE_ROADS: LatLng[][] = [
  [[59.305, 17.92], [59.318, 17.974], [59.327, 18.02], [59.335, 18.066], [59.35, 18.12], [59.367, 18.17]],
  [[59.274, 18.002], [59.298, 18.032], [59.317, 18.05], [59.34, 18.065], [59.372, 18.072]],
  [[59.282, 18.13], [59.298, 18.105], [59.319, 18.086], [59.337, 18.071], [59.36, 18.03]],
  [[59.329, 17.91], [59.338, 17.972], [59.346, 18.034], [59.346, 18.098], [59.355, 18.17]],
  [[59.29, 17.96], [59.301, 18.0], [59.305, 18.055], [59.304, 18.115]],
  [[59.32, 17.97], [59.324, 18.018], [59.324, 18.065], [59.319, 18.111]],
];

export const LOCAL_PARKING: ParkingPlace[] = [
  {
    id: "citygaraget", name: "Citygaraget", address: "Mäster Samuelsgatan 61", area: "Norrmalm",
    lat: 59.3364, lng: 18.0654, kind: "garage", tariff: 1, free: false,
    priceText: "Garageavgift", note: "Centralt garage. Kontrollera aktuell taxa vid infart.", source: "local",
  },
  {
    id: "gallerian", name: "P-hus Gallerian", address: "Regeringsgatan 15", area: "City",
    lat: 59.3319, lng: 18.0672, kind: "garage", tariff: 1, free: false,
    priceText: "Garageavgift", note: "Inomhusparkering mitt i city.", source: "local",
  },
  {
    id: "norra-latin", name: "P-hus Norra Latin", address: "Olof Palmes gata 28", area: "Norrmalm",
    lat: 59.3375, lng: 18.0521, kind: "garage", tariff: 1, free: false,
    priceText: "Garageavgift", note: "Centralt parkeringshus nära T-Centralen.", source: "local",
  },
  {
    id: "odenplansgaraget", name: "Odenplansgaraget", address: "Gyldengatan 2", area: "Vasastan",
    lat: 59.3431, lng: 18.0487, kind: "garage", tariff: 3, free: false,
    priceText: "Garageavgift", note: "Garage vid Odenplan.", source: "local",
  },
  {
    id: "radshusgaraget", name: "Rådhusgaraget", address: "Kungsholmsgatan 28", area: "Kungsholmen",
    lat: 59.3308, lng: 18.0416, kind: "garage", tariff: 2, free: false,
    priceText: "Garageavgift", note: "Parkeringsgarage nära Rådhuset.", source: "local",
  },
  {
    id: "medborgarplatsen", name: "P-hus Medborgarplatsen", address: "Folkungagatan 54", area: "Södermalm",
    lat: 59.3145, lng: 18.0736, kind: "garage", tariff: 3, free: false,
    priceText: "Garageavgift", note: "Centralt garage på Södermalm.", source: "local",
  },
  {
    id: "ringen", name: "Ringen centrumgarage", address: "Götgatan 100", area: "Skanstull",
    lat: 59.3084, lng: 18.0761, kind: "garage", tariff: 3, free: false,
    priceText: "Garageavgift", note: "Garage vid Ringen och Skanstull.", source: "local",
  },
  {
    id: "liljeholmstorget", name: "Liljeholmstorget garage", address: "Liljeholmstorget 7", area: "Liljeholmen",
    lat: 59.3092, lng: 18.0219, kind: "garage", tariff: 3, free: false,
    priceText: "Garageavgift", note: "Garage i direkt anslutning till centrum.", source: "local",
  },
  {
    id: "globen", name: "Globen Shopping garage", address: "Arenavägen 49", area: "Johanneshov",
    lat: 59.2938, lng: 18.0823, kind: "garage", tariff: 4, free: false,
    priceText: "Garageavgift", note: "Stor parkering nära arenorna.", source: "local",
  },
  {
    id: "sjostaden", name: "Heliosgaraget", address: "Heliosgatan 15", area: "Hammarby Sjöstad",
    lat: 59.3018, lng: 18.1028, kind: "garage", tariff: 3, free: false,
    priceText: "Garageavgift", note: "Inomhusparkering i Hammarby Sjöstad.", source: "local",
  },
  {
    id: "vartan", name: "Värtahamnen parkering", address: "Hamnpirsvägen", area: "Värtahamnen",
    lat: 59.3489, lng: 18.1145, kind: "surface", tariff: 3, free: false,
    priceText: "Områdestaxa", note: "Stor markparkering vid hamnen.", source: "local",
  },
  {
    id: "brunnsgatan", name: "Brunnsgatan", address: "Brunnsgatan 18", area: "Norrmalm",
    lat: 59.3364, lng: 18.0678, kind: "street", tariff: 1, free: false,
    priceText: "55 kr/tim", note: "Gatuparkering i taxeområde 1. Läs alltid skylten på plats.", source: "local",
  },
  {
    id: "fleminggatan", name: "Fleminggatan", address: "Fleminggatan 35", area: "Kungsholmen",
    lat: 59.3347, lng: 18.0398, kind: "street", tariff: 2, free: false,
    priceText: "31 kr/tim dagtid", note: "Gatuparkering i taxeområde 2. Avgift dygnet runt.", source: "local",
  },
  {
    id: "dalagatan", name: "Dalagatan", address: "Dalagatan 44", area: "Vasastan",
    lat: 59.3424, lng: 18.0438, kind: "street", tariff: 3, free: false,
    priceText: "20 kr/tim dagtid", note: "Gatuparkering i taxeområde 3. Gratis vissa tider.", source: "local",
  },
  {
    id: "blekingegatan", name: "Blekingegatan", address: "Blekingegatan 40", area: "Södermalm",
    lat: 59.3088, lng: 18.068, kind: "street", tariff: 3, free: false,
    priceText: "20 kr/tim dagtid", note: "Gatuparkering i taxeområde 3. Kontrollera servicedag.", source: "local",
  },
  {
    id: "arstavagen-p", name: "Årstavägen", address: "Årstavägen 38", area: "Årsta",
    lat: 59.2879, lng: 18.0551, kind: "street", tariff: 4, free: false,
    priceText: "10 kr/tim dagtid", note: "Gatuparkering i taxeområde 4. Gratis vissa tider.", source: "local",
  },
  {
    id: "tranebergsvagen", name: "Tranebergsvägen", address: "Tranebergsvägen 45", area: "Traneberg",
    lat: 59.3359, lng: 17.9878, kind: "street", tariff: 4, free: false,
    priceText: "10 kr/tim dagtid", note: "Gatuparkering i taxeområde 4.", source: "local",
  },
  {
    id: "riksby", name: "Riksbyvägen", address: "Riksbyvägen 40", area: "Riksby",
    lat: 59.3438, lng: 17.9479, kind: "street", tariff: 5, free: false,
    priceText: "5 kr/tim dagtid", note: "Gatuparkering i taxeområde 5. Gratis utanför avgiftstid.", source: "local",
  },
  {
    id: "bagarmossen", name: "Lågavägen", address: "Lågavägen 22", area: "Bagarmossen",
    lat: 59.2754, lng: 18.1256, kind: "street", tariff: 5, free: false,
    priceText: "5 kr/tim dagtid", note: "Gatuparkering i taxeområde 5. Gratis utanför avgiftstid.", source: "local",
  },
  {
    id: "apcoa-bromma-sjukhus-besokande", name: "Bromma Sjukhus besöksparkering", address: "Follingbogatan 32", area: "Bromma",
    lat: 59.35805, lng: 17.899, kind: "surface", tariff: null, free: false,
    priceText: "25–27 kr/tim enligt APCOA", note: "Publik besöksparkering med 300 platser, öppen dygnet runt. Taxa verifierad mot APCOA 2026-07-14: 27 kr/tim kl. 07–18 och 25 kr/tim kl. 18–07. Kontrollera aktuell skyltning.",
    spaces: 300, source: "local",
  },
];

function easterSunday(year: number) {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(year, month - 1, day);
}

function sameDate(first: Date, second: Date) {
  return first.getFullYear() === second.getFullYear() && first.getMonth() === second.getMonth() && first.getDate() === second.getDate();
}

export function shiftedDate(date: Date, days: number) {
  const shifted = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  shifted.setDate(shifted.getDate() + days);
  return shifted;
}

export function isSwedishPublicHoliday(date: Date) {
  const year = date.getFullYear();
  const fixedDates = [[0, 1], [0, 6], [4, 1], [5, 6], [11, 25], [11, 26]];
  if (fixedDates.some(([month, day]) => date.getMonth() === month && date.getDate() === day)) return true;
  const easter = easterSunday(year);
  if ([-2, 0, 1, 39].some((offset) => sameDate(date, shiftedDate(easter, offset)))) return true;
  const day = date.getDate();
  if (date.getMonth() === 5 && date.getDay() === 6 && day >= 20 && day <= 26) return true;
  return date.getDay() === 6 && ((date.getMonth() === 9 && day === 31) || (date.getMonth() === 10 && day <= 6));
}

export type StockholmDayType = "weekday" | "eve_or_saturday" | "sunday_or_holiday";

export function classifyStockholmDay(date: Date): StockholmDayType {
  const day = date.getDay();
  const holiday = day === 0 || isSwedishPublicHoliday(date);
  if (holiday) return "sunday_or_holiday";
  const eveOrSaturday = day === 6 || isSwedishPublicHoliday(shiftedDate(date, 1));
  if (eveOrSaturday) return "eve_or_saturday";
  return "weekday";
}

// Officiell prisberäkning baserad på Stockholms stads taxakoder (parkering.stockholm).
export function getCurrentPrice(tariff: TariffId, date = new Date()) {
  const day = date.getDay();
  const hour = date.getHours() + date.getMinutes() / 60;
  const holiday = day === 0 || isSwedishPublicHoliday(date);
  const dayBeforeSundayOrHoliday = !holiday && (day === 6 || isSwedishPublicHoliday(shiftedDate(date, 1)));
  const isRegularWeekday = !holiday && !dayBeforeSundayOrHoliday && day >= 1 && day <= 5;
  // Taxa 1: 55 kr/tim – dygnet runt, alla dagar (Taxakod 1)
  if (tariff === 1) return { amount: 55, label: "55 kr/tim just nu" };

  // Taxa 2: Taxakod 2 – dygnet runt, avgiften varierar
  // - Vardagar utom dag före sön/helgdag (Mån–Tor): 31 kr 07–21, övrig tid 20 kr
  // - Vardag före sön/helgdag (Fredag) & Lördag/Söndag: 31 kr 09–19, övrig tid 20 kr
  if (tariff === 2) {
    if (isRegularWeekday) {
      return hour >= 7 && hour < 21
        ? { amount: 31, label: "31 kr/tim just nu" }
        : { amount: 20, label: "20 kr/tim just nu" };
    }
    return hour >= 9 && hour < 19
      ? { amount: 31, label: "31 kr/tim just nu" }
      : { amount: 20, label: "20 kr/tim just nu" };
  }

  // Taxa 3: Taxakod 3
  // - Vardagar (Mån–Tor): 20 kr/tim 07–19
  // - Vardag före sön/helgdag (Fredag) & Lördag: 15 kr/tim 11–17
  // - Övrig tid: gratis
  if (tariff === 3) {
    if (isRegularWeekday && hour >= 7 && hour < 19)
      return { amount: 20, label: "20 kr/tim just nu" };
    if (dayBeforeSundayOrHoliday && hour >= 11 && hour < 17)
      return { amount: 15, label: "15 kr/tim just nu" };
    return { amount: 0, label: "Gratis just nu" };
  }

  // Taxa 4: Taxakod 4
  // - Vardagar (Mån–Tor): 10 kr/tim 07–19
  // - Vardag före sön/helgdag (Fredag) & Lördag: 10 kr/tim 11–17
  // - Övrig tid: gratis
  if (tariff === 4) {
    if (isRegularWeekday && hour >= 7 && hour < 19)
      return { amount: 10, label: "10 kr/tim just nu" };
    if (dayBeforeSundayOrHoliday && hour >= 11 && hour < 17)
      return { amount: 10, label: "10 kr/tim just nu" };
    return { amount: 0, label: "Gratis just nu" };
  }

  // Taxa 5: Taxakod 5
  // - Vardagar (Mån–Tor): 5 kr/tim 07–19
  // - Lördag, söndag och helgdag: gratis (ingen avgift alls)
  if (isRegularWeekday && hour >= 7 && hour < 19)
    return { amount: 5, label: "5 kr/tim just nu" };
  return { amount: 0, label: "Gratis just nu" };
}

export function distanceKm(a: LatLng, b: LatLng) {
  const rad = (value: number) => (value * Math.PI) / 180;
  const earth = 6371;
  const dLat = rad(b[0] - a[0]);
  const dLng = rad(b[1] - a[1]);
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(dLng / 2) ** 2;
  return earth * 2 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
}
