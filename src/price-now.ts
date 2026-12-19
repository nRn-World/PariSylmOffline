// Delad "Pris just nu"-motor för Taxa 1–5, MC (Taxa 11–15), rörelsehindrad, boende, garage och elbil.
import { classifyStockholmDay, getCurrentPrice, TARIFFS, type ParkingPlace, type TariffId, type VisitorPrice } from "./data";
import { parseEvUsageCost } from "./ev-grouping";

export type PriceStatus = "free_verified" | "free_unverified" | "paid" | "unknown";
export type PriceUnit = "hour" | "kwh" | "evening" | "night" | "day" | "fixed" | "unknown";

export type PriceNowInfo = {
  status: PriceStatus;
  amountNowKr: number | null;
  unit: PriceUnit;
  labelSv: string;
  labelEn: string;
  ordinarySv: string;
  ordinaryEn: string;
  sortRank: number;
  evPriceSv?: string;
  evPriceEn?: string;
  evPriceKnown?: boolean;
  evPriceFree?: boolean;
  evPriceIncluded?: boolean;
  // Sant när källorna anger olika taxa/pris och priset därför visas som osäkert.
  // En sådan plats får aldrig räknas som gratis i filter, sortering eller nålfärg.
  priceUncertain?: boolean;
};

export type McTariffId = 11 | 12 | 13 | 14 | 15;

export function parseMcTariffId(text: string): McTariffId | null {
  const match = /\btaxa\s*(1[1-5])\b/i.exec(text);
  if (!match) return null;
  const num = Number(match[1]);
  return num >= 11 && num <= 15 ? (num as McTariffId) : null;
}

export function getMcCurrentPrice(mcTariff: McTariffId, date: Date): { amount: number; ordinarySv: string; ordinaryEn: string } {
  const dayType = classifyStockholmDay(date);
  const hour = date.getHours() + date.getMinutes() / 60;
  if (mcTariff === 11) {
    return { amount: 13.75, ordinarySv: "MC-taxa 11: 13,75 kr/tim dygnet runt", ordinaryEn: "MC Tariff 11: 13.75 SEK/h 24/7" };
  }
  if (mcTariff === 12) {
    const peak = dayType === "weekday" ? hour >= 7 && hour < 21 : hour >= 9 && hour < 19;
    return {
      amount: peak ? 7.75 : 5,
      ordinarySv: "MC-taxa 12: 7,75 kr/tim (vard 07–21, helg 09–19), annars 5 kr/tim",
      ordinaryEn: "MC Tariff 12: 7.75 SEK/h (weekdays 07–21, weekends 09–19), else 5 SEK/h",
    };
  }
  if (mcTariff === 13) {
    let amount = 0;
    if (dayType === "weekday" && hour >= 7 && hour < 19) amount = 5;
    else if (dayType === "eve_or_saturday" && hour >= 11 && hour < 17) amount = 3.75;
    return {
      amount,
      ordinarySv: "MC-taxa 13: 5 kr/tim vard 07–19, 3,75 kr/tim lör 11–17, övrig tid gratis",
      ordinaryEn: "MC Tariff 13: 5 SEK/h weekdays 07–19, 3.75 SEK/h Sat 11–17, otherwise free",
    };
  }
  if (mcTariff === 14) {
    const active = (dayType === "weekday" && hour >= 7 && hour < 19) || (dayType === "eve_or_saturday" && hour >= 11 && hour < 17);
    return {
      amount: active ? 2.5 : 0,
      ordinarySv: "MC-taxa 14: 2,50 kr/tim vard 07–19 & lör 11–17, övrig tid gratis",
      ordinaryEn: "MC Tariff 14: 2.50 SEK/h weekdays 07–19 & Sat 11–17, otherwise free",
    };
  }
  const active = dayType === "weekday" && hour >= 7 && hour < 19;
  return {
    amount: active ? 2.5 : 0,
    ordinarySv: "MC-taxa 15: 2,50 kr/tim vard 07–19, övrig tid gratis",
    ordinaryEn: "MC Tariff 15: 2.50 SEK/h weekdays 07–19, otherwise free",
  };
}

function formatKr(amount: number, english: boolean): string {
  const fixed = Number.isInteger(amount) ? String(amount) : amount.toFixed(2).replace(/\.?0+$/, "");
  return english ? fixed : fixed.replace(".", ",");
}

const TARIFF_FULL_EN: Record<TariffId, string> = {
  1: "55 SEK/h, around the clock, every day including Saturdays, Sundays and public holidays.",
  2: "Weekdays (except day before Sun/holiday): 31 SEK/h 07–21, other times 20 SEK/h. Day before Sun/holiday and Sun/holiday: 31 SEK/h 09–19, other times 20 SEK/h. Fee around the clock.",
  3: "Weekdays (except day before Sun/holiday): 20 SEK/h 07–19. Day before Sun/holiday (e.g. Saturday): 15 SEK/h 11–17. Other times: no fee.",
  4: "Weekdays (except day before Sun/holiday): 10 SEK/h 07–19. Day before Sun/holiday (e.g. Saturday): 10 SEK/h 11–17. Other times: no fee.",
  5: "Weekdays (except day before Sun/holiday): 5 SEK/h 07–19. Other times (incl. Saturday, Sunday and public holiday): no fee.",
};

function localizeText(text: string, english: boolean): string {
  if (!english) return text;
  return text
    .replace(/\bkr\/tim(?:me)?\b/gi, "SEK/h")
    .replace(/\bkr\/kWh\b/gi, "SEK/kWh")
    .replace(/\bkr\/månad\b/gi, "SEK/month")
    .replace(/\bkr\/dygn\b/gi, "SEK/day")
    .replace(/\b(\d+(?:[.,]\d+)?)\s*kr\b/gi, "$1 SEK")
    .replace(/\bAvgiftsfri enligt Stockholm Parkering\b/gi, "Free per Stockholm Parkering")
    .replace(/\bAvgiftsfri enligt OpenStreetMap \(ej verifierad\)\b/gi, "Free per OpenStreetMap (unverified)")
    .replace(/\bAvgift enligt OpenStreetMap\b/gi, "Fee per OpenStreetMap")
    .replace(/\bPris ej verifierat\b/gi, "Price not verified")
    .replace(/\bPris ej rapporterat\b/gi, "Price not reported")
    .replace(/\bLaddpris okänt\b/gi, "Charging price unknown")
    .replace(/\bAntal uttag okänt\b/gi, "Connector count unknown")
    .replace(/\bGarageavgift\b/gi, "Garage fee")
    .replace(/\bBoende:\s*/gi, "Resident permit: ")
    .replace(/\btimmar\b/gi, "hours")
    .replace(/\btim\b/gi, "h")
    .replace(/(\d),(\d)/g, "$1.$2");
}

function localizeActiveText(active: string | undefined, english: boolean): string {
  if (!active) return "";
  const tidy = active.replace(/(\d{1,2})(\d{2})\s*[-–]\s*(\d{1,2})(\d{2})/g, (_m, h1, m1, h2, m2) => `${String(h1).padStart(2, "0")}:${m1}–${String(h2).padStart(2, "0")}:${m2}`);
  if (!english) return tidy;
  return tidy
    .replace(/\bAlla dagar\b/gi, "All days")
    .replace(/\bVardagar\b/gi, "Weekdays")
    .replace(/\bLördagar\b/gi, "Saturdays")
    .replace(/\bSöndagar\b/gi, "Sundays")
    .replace(/\bhelgdagar\b/gi, "public holidays")
    .replace(/\bMån\s*[-–]\s*Lör\b/gi, "Mon–Sat")
    .replace(/\bMån\s*[-–]\s*Fre\b/gi, "Mon–Fri")
    .replace(/\bLör\s*[-–]\s*Sön\b/gi, "Sat–Sun")
    .replace(/\bSön\s*[-–]\s*Helgdag\b/gi, "Sun–holiday")
    .replace(/\bMån\b/gi, "Mon")
    .replace(/\bTis\b/gi, "Tue")
    .replace(/\bOns\b/gi, "Wed")
    .replace(/\bTor\b/gi, "Thu")
    .replace(/\bFre\b/gi, "Fri")
    .replace(/\bLör\b/gi, "Sat")
    .replace(/\bSön\b/gi, "Sun");
}

function priceUnitLabel(amount: number, unit: PriceUnit, english: boolean): string {
  const value = formatKr(amount, english);
  if (unit === "hour") return english ? `${value} SEK/h` : `${value} kr/tim`;
  if (unit === "kwh") return english ? `${value} SEK/kWh` : `${value} kr/kWh`;
  if (unit === "evening") return english ? `${value} SEK/evening` : `${value} kr/kväll`;
  if (unit === "night") return english ? `${value} SEK/night` : `${value} kr/natt`;
  if (unit === "day") return english ? `${value} SEK/24 h` : `${value} kr/dygn`;
  return english ? `${value} SEK` : `${value} kr`;
}

function visitorProductUnit(product: VisitorPrice): PriceUnit {
  if (product.unit === "hour") return "hour";
  if (product.unit === "evening") return "evening";
  if (product.unit === "night") return "night";
  if (product.unit === "day") return "day";
  return "fixed";
}

function isVisitorProductActive(product: VisitorPrice, now: Date): boolean {
  const day = now.getDay();
  const weekend = day === 0 || day === 6;
  if (product.days === "weekday" && weekend) return false;
  if (product.days === "weekend" && !weekend) return false;
  if (product.startHour === undefined || product.endHour === undefined) return true;
  const hour = now.getHours() + now.getMinutes() / 60;
  if (product.startHour === product.endHour) return true;
  if (product.startHour < product.endHour) return hour >= product.startHour && hour < product.endHour;
  return hour >= product.startHour || hour < product.endHour;
}

function productSummary(product: VisitorPrice, english: boolean): string {
  const name = english ? product.nameEn : product.nameSv;
  const unit = visitorProductUnit(product);
  const price = priceUnitLabel(product.amount, unit, english);
  const active = localizeActiveText(product.activeText, english);
  return `${name}: ${price}${active ? ` (${active})` : ""}`;
}

function evPriceFields(place: ParkingPlace): Pick<PriceNowInfo, "evPriceSv" | "evPriceEn" | "evPriceKnown" | "evPriceFree" | "evPriceIncluded"> {
  let raw: string | undefined;
  if (place.evUsageCost) raw = place.evUsageCost;
  else if (place.evPriceText) raw = place.evPriceText;
  else if ((place.evSpaces ?? 0) > 0 || (place.evConnections?.length ?? 0) > 0) {
    if (place.source === "ocm" || place.source === "osm" || place.source === "osm-ev") raw = place.priceText;
  }
  if (!raw) {
    return { evPriceSv: "Laddpris okänt", evPriceEn: "Charging price unknown", evPriceKnown: false, evPriceFree: false, evPriceIncluded: false };
  }
  const sv = parseEvUsageCost(raw, false);
  const en = parseEvUsageCost(raw, true);
  if (!sv.known) {
    return { evPriceSv: sv.priceText, evPriceEn: en.priceText, evPriceKnown: false, evPriceFree: false, evPriceIncluded: false };
  }
  const included = /included in parking|ingår i parkeringsavgiften/i.test(`${raw} ${sv.priceText}`);
  return { evPriceSv: sv.priceText, evPriceEn: en.priceText, evPriceKnown: true, evPriceFree: sv.evFree && !included, evPriceIncluded: included };
}

function resolvePriceNowRaw(place: ParkingPlace, now = new Date()): PriceNowInfo {
  const evFields = evPriceFields(place);
  const hasEv = (place.evSpaces ?? 0) > 0 || (place.evConnections?.length ?? 0) > 0;
  // Reserverade PRH-/MC-platser är gatuparkering enligt föreskrift. Ett garage eller en
  // vanlig parkeringsanläggning som har några PRH-platser bland besöksplatserna är inte
  // reserverad – den ska visa sitt vanliga besökspris, inte "Gratis med PRH-tillstånd".
  const isDisabledStreet = place.kind === "street" && (place.disabledSpaces ?? 0) > 0 && !place.mcTariff;
  const isMcOnly = place.kind === "street" && (place.mcSpaces ?? 0) > 0;

  const isOsmSource = place.source === "osm" || place.source === "osm-ev" || place.source === "osm-disabled";
  // Reserverade PRH-platser är avgiftsfria med giltigt parkeringstillstånd. Föreskriftens
  // vanliga taxetext gäller andra fordon och får aldrig visas som "pris just nu" här.
  if (isDisabledStreet && !isOsmSource) {
    return {
      status: "free_verified",
      amountNowKr: 0,
      unit: "fixed",
      labelSv: "Gratis med PRH-tillstånd",
      labelEn: "Free with disabled permit",
      ordinarySv: "Avgiftsfri gatuparkering med giltigt PRH-tillstånd. Endast fordon med giltigt parkeringstillstånd för rörelsehindrade. Kontrollera skyltning på plats.",
      ordinaryEn: "Free street parking with a valid disabled parking permit. Only vehicles with a valid disabled parking permit. Check signs on site.",
      sortRank: 0,
      ...evFields,
    };
  }

  if (isMcOnly && !place.mcTariff) {
    // Föreskriften kan sakna MC-taxa (endast ett fåtal platser). Då visas inget
    // vanligt biltaxepris för motorcykel – priset är okänt och skylten gäller.
    if (place.free && !isOsmSource) {
      return {
        status: "free_verified",
        amountNowKr: 0,
        unit: "fixed",
        labelSv: "Gratis just nu",
        labelEn: "Free now",
        ordinarySv: "MC-parkering enligt föreskrift – avgiftsfri. Kontrollera skyltning på plats.",
        ordinaryEn: "Motorcycle parking per regulation – free of charge. Check signs on site.",
        sortRank: 0,
        ...evFields,
      };
    }
    return {
      status: "unknown",
      amountNowKr: null,
      unit: "unknown",
      labelSv: "MC-pris okänt",
      labelEn: "Motorcycle price unknown",
      ordinarySv: "Föreskriften saknar MC-taxa för denna plats. Kontrollera skyltning på plats.",
      ordinaryEn: "The regulation has no motorcycle rate for this place. Check signs on site.",
      sortRank: 99999,
      ...evFields,
    };
  }

  if (place.mcTariff) {
    const mc = getMcCurrentPrice(place.mcTariff, now);
    if (mc.amount === 0) {
      return {
        status: "free_verified",
        amountNowKr: 0,
        unit: "fixed",
        labelSv: "Gratis just nu",
        labelEn: "Free now",
        ordinarySv: mc.ordinarySv,
        ordinaryEn: mc.ordinaryEn,
        sortRank: 0,
        ...evFields,
      };
    }
    return {
      status: "paid",
      amountNowKr: mc.amount,
      unit: "hour",
      labelSv: `${formatKr(mc.amount, false)} kr/tim just nu`,
      labelEn: `${formatKr(mc.amount, true)} SEK/h now`,
      ordinarySv: mc.ordinarySv,
      ordinaryEn: mc.ordinaryEn,
      sortRank: 10 + mc.amount,
      ...evFields,
    };
  }

  // MC-, boende- och laddningstaxor (förhyrda/kWh) är egna typer och får aldrig bli bilens "pris just nu".
  const carProducts = place.visitorPrices?.filter((product) =>
    !/\bmc\b|motorcykel|motorcycle|boende|resident|laddning|förhyrd|forhyrd|fasta platser/i.test(`${product.nameSv} ${product.nameEn}`),
  ) ?? [];
  const summarySv = carProducts.map((product) => productSummary(product, false)).join(" · ");
  const summaryEn = carProducts.map((product) => productSummary(product, true)).join(" · ");

  // Garage med kända öppettider ska inte visa en dagtaxa när det är stängt.
  if (place.kind === "garage" && place.openingHours) {
    const hour = now.getHours() + now.getMinutes() / 60;
    const { openHour, closeHour } = place.openingHours;
    const open = closeHour >= 24
      ? hour >= openHour
      : closeHour <= openHour
        ? hour >= openHour || hour < closeHour
        : hour >= openHour && hour < closeHour;
    if (!open) {
      const openLabel = `${String(openHour).padStart(2, "0")}:00`;
      return {
        status: "unknown",
        amountNowKr: null,
        unit: "unknown",
        labelSv: `Stängt nu · öppnar ${openLabel}`,
        labelEn: `Closed now · opens ${openLabel}`,
        ordinarySv: summarySv || place.priceText || "Kontrollera skylt och betalautomat på plats.",
        ordinaryEn: summaryEn || localizeText(place.priceText || "Check signs and payment machine on site.", true),
        sortRank: 99999,
        ...evFields,
      };
    }
  }

  if (carProducts.length > 0) {
    const active = carProducts.filter((product) => isVisitorProductActive(product, now));
    // En uttrycklig tidsperiod (t.ex. natt 01–08 eller kväll 19–24) väger tyngre än en
    // allmän timtaxa som gäller dygnet runt. Annars visade Konserthusgaraget 95 kr/tim
    // klockan 02:28 trots att nattaxan 75 kr/natt gäller 01–08.
    const hasExplicitWindow = (product: VisitorPrice) =>
      product.startHour !== undefined && product.endHour !== undefined
      && !(product.startHour === 0 && product.endHour === 24);
    const explicitActive = active.filter(hasExplicitWindow);
    const pool = explicitActive.length > 0 ? explicitActive : active.length > 0 ? active : carProducts;
    const unitPriority = (u: VisitorPrice["unit"], explicit: boolean) => {
      if (explicit) return u === "evening" || u === "night" ? 0 : u === "hour" ? 1 : u === "fixed" ? 2 : 3;
      return u === "hour" ? 0 : u === "evening" || u === "night" ? 1 : u === "fixed" ? 2 : 3;
    };
    const scored = pool.map((product) => {
      const unit = visitorProductUnit(product);
      const explicit = pool === explicitActive && hasExplicitWindow(product);
      return { product, unit, priority: unitPriority(product.unit, explicit) };
    }).sort((a, b) => a.priority - b.priority || a.product.amount - b.product.amount);
    const best = scored[0];
    const free = best.product.amount === 0;
    const amountLabelSv = priceUnitLabel(best.product.amount, best.unit, false);
    const amountLabelEn = priceUnitLabel(best.product.amount, best.unit, true);
    const nowSuffixSv = best.unit === "day" || best.unit === "fixed" ? "" : " just nu";
    const nowSuffixEn = best.unit === "day" || best.unit === "fixed" ? "" : " now";
    // Ärbar enhetssortering: gratis (0), timpris (10+), period/fast (10 000+), okänt (99 999).
    const sortRank = free
      ? 0
      : best.unit === "hour"
        ? 10 + best.product.amount
        : 10_000 + best.product.amount;
    return {
      status: free ? "free_verified" : "paid",
      amountNowKr: best.product.amount,
      unit: best.unit,
      labelSv: free ? (best.unit === "hour" || best.unit === "fixed" ? "Gratis just nu" : `Gratis ${amountLabelSv}`) : `${amountLabelSv}${nowSuffixSv}`,
      labelEn: free ? (best.unit === "hour" || best.unit === "fixed" ? "Free now" : `Free ${amountLabelEn}`) : `${amountLabelEn}${nowSuffixEn}`,
      ordinarySv: summarySv,
      ordinaryEn: summaryEn,
      sortRank,
      ...evFields,
    };
  }

  if (place.visitorIntervals && place.visitorIntervals.length > 0) {
    const day = now.getDay();
    const isWeekend = day === 0 || day === 6;
    const hour = now.getHours() + now.getMinutes() / 60;
    const active = place.visitorIntervals.find((iv) => {
      if (iv.days === "weekday" && isWeekend) return false;
      if (iv.days === "weekend" && !isWeekend) return false;
      if (iv.startHour !== undefined && iv.endHour !== undefined) {
        if (iv.startHour < iv.endHour) return hour >= iv.startHour && hour < iv.endHour;
        return hour >= iv.startHour || hour < iv.endHour;
      }
      return true;
    }) ?? place.visitorIntervals[0];
    const summarySv = place.visitorIntervals.map((iv) => `${iv.label}: ${formatKr(iv.ratePerHour, false)} kr/tim`).join(" · ");
    const summaryEn = place.visitorIntervals.map((iv) => `${iv.label}: ${formatKr(iv.ratePerHour, true)} SEK/h`).join(" · ");
    return {
      status: active.ratePerHour === 0 ? "free_verified" : "paid",
      amountNowKr: active.ratePerHour,
      unit: "hour",
      labelSv: active.ratePerHour === 0 ? "Gratis just nu" : `${formatKr(active.ratePerHour, false)} kr/tim just nu`,
      labelEn: active.ratePerHour === 0 ? "Free now" : `${formatKr(active.ratePerHour, true)} SEK/h now`,
      ordinarySv: summarySv,
      ordinaryEn: summaryEn,
      sortRank: active.ratePerHour === 0 ? 0 : 10 + active.ratePerHour,
      ...evFields,
    };
  }

  // Ett garage får aldrig ärva gatans taxa. Har garaget inget eget pris (siffra eller
  // operatörens taxeposter) visas Pris okänt i stället för påhittad gatutaxa.
  if (place.kind === "garage" && place.tariff) {
    const explicitPrice = /\d+\s*(?:kr|SEK)\s*\/\s*(?:tim|timme|h|kväll|natt|dygn)\b/i.test(place.priceText ?? "")
      || /\d+\s*(?:kr|SEK)\s*\/\s*(?:tim|timme|h|kväll|natt|dygn)\b/i.test(place.note ?? "");
    if (!explicitPrice && !(place.visitorPrices?.length)) {
      return {
        status: "unknown",
        amountNowKr: null,
        unit: "unknown",
        labelSv: "Pris okänt",
        labelEn: "Price unknown",
        ordinarySv: `Garageavgift enligt operatören – ${place.priceText || "kontrollera skylt och betalautomat"}. Kontrollera alltid skyltningen på plats.`,
        ordinaryEn: `Garage fee set by the operator – ${place.priceText && !/^[\d\s.,]+$/.test(place.priceText) && place.priceText !== "Garageavgift" ? place.priceText + ". " : ""}check signs and payment machine on site.`,
        sortRank: 99999,
        ...evFields,
      };
    }
  }

  if (place.tariff && place.kind !== "garage") {
    const live = getCurrentPrice(place.tariff, now);
    const meta = TARIFFS[place.tariff];
    const residentMatch = /Boende:\s*(.+)$/i.exec(place.priceText);
    const residentRaw = residentMatch?.[1]?.replace(/\.\s*$/, "").trim();
    const residentSv = residentRaw && place.isResidentPermit ? ` · Boende: ${residentRaw}` : (residentRaw && !isDisabledStreet && !isMcOnly ? ` · Boende: ${residentRaw}` : "");
    const residentEn = residentRaw && (!isDisabledStreet && !isMcOnly)
      ? ` · Resident permit: ${localizeText(residentRaw, true)}`
      : "";
    const baseSv = `Taxa ${place.tariff}: ${meta.hours}`;
    const baseEn = `Tariff ${place.tariff}: ${TARIFF_FULL_EN[place.tariff]}`;
    const prefixSv = isDisabledStreet ? "Endast med giltigt PRH-tillstånd" : isMcOnly ? "Endast motorcykel" : "";
    const prefixEn = isDisabledStreet ? "Valid disabled parking permit required" : isMcOnly ? "Motorcycles only" : "";
    const ordinarySv = [prefixSv, `${baseSv}${residentSv}`].filter(Boolean).join(" · ");
    const ordinaryEn = [prefixEn, `${baseEn}${residentEn}`].filter(Boolean).join(" · ");
    if (live.amount === 0) {
      return {
        status: "free_verified",
        amountNowKr: 0,
        unit: "fixed",
        labelSv: "Gratis just nu",
        labelEn: "Free now",
        ordinarySv,
        ordinaryEn,
        sortRank: 0,
        ...evFields,
      };
    }
    return {
      status: "paid",
      amountNowKr: live.amount,
      unit: "hour",
      labelSv: `${formatKr(live.amount, false)} kr/tim just nu`,
      labelEn: `${formatKr(live.amount, true)} SEK/h now`,
      ordinarySv,
      ordinaryEn,
      sortRank: 10 + live.amount,
      ...evFields,
    };
  }

  // Ren laddstation utan parkeringstaxa: visa laddpriset (kWh/tim) som huvudpris.
  // Garage är alltid parkeringsplatser – laddpriset visas separat och aldrig som garagepris.
  const evOnly = hasEv && !place.free && place.kind !== "garage";
  if (evOnly && (place.evUsageCost || place.evPriceText || place.source === "ocm" || place.source === "osm-ev" || (place.source === "osm" && hasEv))) {
    const raw = place.evUsageCost ?? place.evPriceText ?? place.priceText;
    const sv = parseEvUsageCost(raw, false);
    const en = parseEvUsageCost(raw, true);
    if (sv.known) {
      const free = sv.free;
      const verified = place.source !== "osm" && place.source !== "osm-ev";
      const status: PriceStatus = free ? (verified ? "free_verified" : "free_unverified") : "paid";
      const isEnergy = sv.unit === "kWh";
      const suffixSv = free ? "" : isEnergy ? "" : " just nu";
      const suffixEn = free ? "" : isEnergy ? "" : " now";
      const labelSv = free
        ? (verified ? (sv.evFree && !sv.free ? "Gratis laddning (p-avgift kan gälla)" : "Gratis laddning") : "Osäker gratis laddning (OSM)")
        : `${sv.priceText}${suffixSv}`;
      const labelEn = free
        ? (verified ? "Free charging" : "Unverified free charging (OSM)")
        : `${en.priceText}${suffixEn}`;
      const sortRank = free
        ? (verified ? 0 : 5)
        : isEnergy
          ? 50_000 + (sv.amount ?? 0)
          : sv.unit === "hour"
            ? 10 + (sv.amount ?? 0)
            : 10_000 + (sv.amount ?? 0);
      return {
        status,
        amountNowKr: sv.amount,
        unit: isEnergy ? "kwh" : sv.unit === "hour" ? "hour" : "fixed",
        labelSv,
        labelEn,
        ordinarySv: sv.priceText,
        ordinaryEn: en.priceText,
        sortRank,
        ...evFields,
      };
    }
    if (evOnly) {
      return {
        status: "unknown",
        amountNowKr: null,
        unit: "unknown",
        labelSv: "Laddpris okänt",
        labelEn: "Charging price unknown",
        ordinarySv: "Laddpris och parkeringsavgift saknas i källan. Kontrollera skylt och app på plats.",
        ordinaryEn: "Charging price and parking fee are missing in the source. Check signs and app on site.",
        sortRank: 99999,
        ...evFields,
      };
    }
  }

  if (place.free) {
    const verified = place.verifiedFree ?? (place.source !== "osm" && place.source !== "osm-ev" && place.source !== "osm-disabled");
    if (!verified) {
      return {
        status: "free_unverified",
        amountNowKr: 0,
        unit: "fixed",
        labelSv: "Osäker gratis (OSM)",
        labelEn: "Unverified free (OSM)",
        ordinarySv: "Rapporterad som gratis i OpenStreetMap – ej verifierad mot stadens föreskrifter",
        ordinaryEn: "Marked free in OpenStreetMap – not verified against official city rules",
        sortRank: 5,
        ...evFields,
      };
    }
    return {
      status: "free_verified",
      amountNowKr: 0,
      unit: "fixed",
      labelSv: "Gratis",
      labelEn: "Free",
      ordinarySv: localizeText(place.priceText || "Avgiftsfri parkering", false),
      ordinaryEn: localizeText(place.priceText || "Free parking", true),
      sortRank: 0,
      ...evFields,
    };
  }

  // "2 tim fritt, därefter 55 kr/tim": de första timmarna är gratis vid ankomst.
  const initialFree = /^\s*(\d+)\s*tim(?:mar)?\s*fritt/i.exec(place.priceText);
  if (initialFree) {
    const hours = Number(initialFree[1]);
    if (Number.isFinite(hours) && hours > 0) {
      return {
        status: "free_verified",
        amountNowKr: 0,
        unit: "fixed",
        labelSv: `Gratis första ${hours} tim`,
        labelEn: `Free first ${hours} h`,
        ordinarySv: place.priceText,
        ordinaryEn: localizeText(place.priceText, true),
        sortRank: 1,
        ...evFields,
      };
    }
  }

  // Garage får aldrig visa laddpris (kr/kWh) som parkeringspris (t.ex. Hjärnegaraget & Södermälarstrand).
  const kwhMatch = place.kind !== "garage" ? /(?:^|[\s(])(\d+(?:[.,]\d+)?)\s*(?:kr|SEK)\s*\/\s*kWh\b/i.exec(place.priceText) : null;
  if (kwhMatch) {
    const amount = Number(kwhMatch[1].replace(",", "."));
    if (Number.isFinite(amount)) {
      return {
        status: amount === 0 ? "free_verified" : "paid",
        amountNowKr: amount,
        unit: "kwh",
        labelSv: amount === 0 ? "Gratis" : `${formatKr(amount, false)} kr/kWh`,
        labelEn: amount === 0 ? "Free" : `${formatKr(amount, true)} SEK/kWh`,
        ordinarySv: place.priceText,
        ordinaryEn: localizeText(place.priceText, true),
        sortRank: amount === 0 ? 0 : 50_000 + amount,
        ...evFields,
      };
    }
  }

  const hasRange = /\d+\s*[–-]\s*\d+\s*(?:kr|SEK)\s*\/\s*tim/i.test(place.priceText);
  const parsedNum = hasRange ? null : /(?:^|[\s(])(\d+(?:[.,]\d+)?)\s*(?:kr|SEK)\s*\/\s*tim\b/i.exec(place.priceText);
  if (parsedNum) {
    const kr = Number(parsedNum[1].replace(",", "."));
    if (Number.isFinite(kr)) {
      return {
        status: kr === 0 ? "free_verified" : "paid",
        amountNowKr: kr,
        unit: "hour",
        labelSv: kr === 0 ? "Gratis just nu" : `${formatKr(kr, false)} kr/tim`,
        labelEn: kr === 0 ? "Free now" : `${formatKr(kr, true)} SEK/h`,
        ordinarySv: place.priceText,
        ordinaryEn: localizeText(place.priceText, true),
        sortRank: kr === 0 ? 0 : 10 + kr,
        ...evFields,
      };
    }
  }

  const chargingOnly = hasEv && !place.tariff && place.kind !== "garage";
  const onlyChargingText = /^(?:laddpris okänt|\d+(?:[.,]\d+)?\s*(?:kr|sek)\s*\/\s*kwh)$/i.test((place.priceText ?? "").trim());
  return {
    status: "unknown",
    amountNowKr: null,
    unit: "unknown",
    labelSv: chargingOnly ? "Laddpris okänt" : "Pris okänt",
    labelEn: chargingOnly ? "Charging price unknown" : "Price unknown",
    ordinarySv: place.priceText && !/^pris ej verifierat$/i.test(place.priceText) && !(place.kind === "garage" && onlyChargingText)
      ? place.priceText
      : place.kind === "garage"
        ? "Besökspris för bil saknas i källan (eventuell laddning eller förhyrd taxa visas separat). Kontrollera skylt och betalautomat på plats."
        : "Pris ej rapporterat i kartdata",
    ordinaryEn: place.priceText && !/^pris ej verifierat$/i.test(place.priceText) && !(place.kind === "garage" && onlyChargingText)
      ? localizeText(place.priceText, true)
      : place.kind === "garage"
        ? "Visitor car parking fee is missing in the source (any charging or reserved rate is shown separately). Check signs and payment machine on site."
        : "Price not reported in map data",
    sortRank: 99999,
    ...evFields,
  };
}

// Motstridiga tariffkällor får aldrig visas som gratis. Det gäller även när båda
// källorna anger betaltaxa men olika taxa (t.ex. Taxa 3 mot Taxa 1): på natten är
// Taxa 3 gratis medan Taxa 1 kostar dygnet runt, så "Gratis just nu" vore fel.
// Så fort det beräknade priset (eller laddpriset) skulle bli gratis och källorna
// anger olika taxa/pris visas priset som osäkert och platsen utesluts från Gratis,
// gratis laddning och gratis-sortering. Ett betalt huvudpris behålls som det är.
// Priset räknas per plats och minut. Lista, karta, sortering och filter frågar samma
// plats många gånger under en rendering – cachen gör sökningar och filter lätta utan att
// svaret ändras (priserna byter bara vid hel- och halvtimmar).
const PRICE_CACHE = new WeakMap<ParkingPlace, { bucket: number; info: PriceNowInfo }>();

export function resolvePriceNow(place: ParkingPlace, now = new Date()): PriceNowInfo {
  const bucket = Math.floor(now.getTime() / 60_000);
  const cached = PRICE_CACHE.get(place);
  if (cached && cached.bucket === bucket) return cached.info;
  const info = resolvePriceNowRaw(place, now);
  const conflict = place.priceConflict;
  const finish = (result: PriceNowInfo) => {
    PRICE_CACHE.set(place, { bucket, info: result });
    return result;
  };
  if (!conflict) return finish(info);
  const labels = Array.from(new Set(
    [conflict.winnerPrice, ...conflict.otherSources.map((entry) => entry.price)]
      .map((value) => value.trim())
      .filter(Boolean),
  ));
  if (labels.length < 2) return finish(info);
  const isFreeLabel = (value: string) => /^(gratis|free|avgiftsfri|avgiftsfritt)(\s|$)/i.test(value.trim());
  const winnerFree = isFreeLabel(conflict.winnerPrice);
  const infoIsFree = info.status === "free_verified" || info.status === "free_unverified";
  if (!infoIsFree && !winnerFree) return finish(info);
  return finish({
    ...info,
    status: "unknown",
    amountNowKr: null,
    unit: "unknown",
    labelSv: "Pris osäkert – källor anger olika",
    labelEn: "Price uncertain – sources disagree",
    ordinarySv: `Källor anger olika pris (${labels.join(" / ")}). Kontrollera skylten på plats. ${info.ordinarySv}`,
    ordinaryEn: `Sources disagree about the price (${labels.join(" / ")}). Check the sign on site. ${info.ordinaryEn}`,
    sortRank: 90000,
    // Gratis laddning / ingår i p-avgift får inte heller påstås vid motstridiga källor.
    evPriceFree: false,
    evPriceIncluded: false,
    priceUncertain: true,
  });
}
