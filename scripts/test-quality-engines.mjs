// Omfattande enhetstester för alla nya kvalitetsmotorer i ParkiSthlm.
import assert from "node:assert/strict";
import { build } from "esbuild";

const modules = [
  "src/tariff-pricing.ts",
  "src/price-now.ts",
  "src/dedupe.ts",
  "src/name-sanitizer.ts",
  "src/distance-ref.ts",
  "src/ev-grouping.ts",
  "src/place-filtering.ts",
  "src/search-helpers.ts",
  "src/deep-links.ts",
  "src/payment-apps.ts",
];

const bundle = await build({
  entryPoints: modules,
  bundle: true,
  format: "esm",
  platform: "node",
  write: false,
  outdir: "out-tests",
});

async function load(name) {
  const file = bundle.outputFiles.find((f) => f.path.endsWith(`${name}.js`));
  assert.ok(file, `Saknar bunt för ${name}`);
  return import(`data:text/javascript;base64,${Buffer.from(file.text).toString("base64")}`);
}

const pricing = await load("tariff-pricing");
const priceNow = await load("price-now");
const dedupe = await load("dedupe");
const sanitizer = await load("name-sanitizer");
const distRef = await load("distance-ref");
const ev = await load("ev-grouping");
const filtering = await load("place-filtering");
const search = await load("search-helpers");
const links = await load("deep-links");
const paymentApps = await load("payment-apps");

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`  ✓ ${name}`);
}

console.log("Kör kvalitetstester för ParkiSthlm...");

test("Flerdagskalkylatorn Taxa 4: tors 17 dec 22:21 -> lör 19 dec 01:21 = 120 kr med exakta 07:00–19:00", () => {
  const start = new Date(2026, 11, 17, 22, 21); // Torsdag 17 dec 2026 22:21
  const end = new Date(2026, 11, 19, 1, 21);   // Lördag 19 dec 2026 01:21
  const calc = pricing.calculateTariffFee(4, start, end);
  assert.ok(calc);
  assert.equal(calc.total, 120);
  const friPaid = calc.segments.find((s) => s.dateKey === "2026-12-18" && s.amount === 10);
  assert.ok(friPaid, "Fredagens avgiftsperiod 07:00–19:00 måste ingå");
  assert.equal(friPaid.start.getHours(), 7);
  assert.equal(friPaid.start.getMinutes(), 0);
  assert.equal(friPaid.end.getHours(), 19);
  assert.equal(friPaid.end.getMinutes(), 0);
  assert.equal(friPaid.cost, 120);
});

test("Flerdagskalkylatorn Taxa 4 över lördagseftermiddag inkluderar lör 11:00–17:00", () => {
  const start = new Date(2026, 11, 17, 22, 21);
  const end = new Date(2026, 11, 19, 15, 0); // Lördag 15:00 -> +4h * 10 = +40 kr = 160 kr
  const calc = pricing.calculateTariffFee(4, start, end);
  assert.ok(calc);
  assert.equal(calc.total, 160);
});

test("Kalkylatorn hanterar slut före start och exakta gränsöverskridanden", () => {
  assert.equal(pricing.calculateTariffFee(3, new Date(2026, 3, 14, 15, 0), new Date(2026, 3, 14, 14, 0)), null);
  const exact = pricing.calculateTariffFee(3, new Date(2026, 3, 14, 7, 0), new Date(2026, 3, 14, 19, 0));
  assert.equal(exact.total, 240);
  assert.equal(exact.segments.length, 1);
});

test("Pris just nu: MC på Heleneborgsgatan kl 22:23 = Gratis just nu + ordinarie tider", () => {
  const place = {
    id: "mc-heleneborg",
    name: "MC-parkering",
    address: "Heleneborgsgatan",
    area: "Stockholms stad · Södermalm",
    lat: 59.3187,
    lng: 18.0329,
    kind: "street",
    tariff: null,
    mcTariff: 13,
    free: false,
    priceText: "Taxa enligt Stockholms stad: taxa 13",
    note: "",
    mcSpaces: 1,
    source: "stockholm-open-data",
  };
  const info = priceNow.resolvePriceNow(place, new Date(2026, 11, 17, 22, 23));
  assert.equal(info.status, "free_verified");
  assert.equal(info.labelSv, "Gratis just nu");
  assert.ok(info.ordinarySv.includes("5 kr/tim vard 07–19"));
});

test("Pris just nu: okänt pris sorteras sist, verifierad gratis före osäker OSM gratis", () => {
  const unknown = { id: "u", name: "X", address: "A", area: "S", lat: 59.3, lng: 18.0, kind: "surface", tariff: null, free: false, priceText: "Pris ej verifierat", note: "", source: "osm" };
  const osmFree = { id: "of", name: "Luntmakargatan", address: "Luntmakargatan", area: "S", lat: 59.3, lng: 18.0, kind: "street", tariff: null, free: true, verifiedFree: false, priceText: "Avgiftsfri enligt OSM", note: "", source: "osm" };
  const offFree = { id: "vf", name: "Officiell", address: "Gata", area: "S", lat: 59.3, lng: 18.0, kind: "street", tariff: null, free: true, verifiedFree: true, priceText: "Avgiftsfri", note: "", source: "stockholm-open-data" };
  const pUnknown = priceNow.resolvePriceNow(unknown);
  const pOsm = priceNow.resolvePriceNow(osmFree);
  const pOff = priceNow.resolvePriceNow(offFree);
  assert.ok(pOff.sortRank < pOsm.sortRank);
  assert.ok(pOsm.sortRank < pUnknown.sortRank);
  assert.equal(pOsm.status, "free_unverified");
});

test("Namntvätt tar bort skräp/test och rättar kända felstavningar och koordinatadresser", () => {
  assert.equal(sanitizer.isTestOrJunkPlace("TEST"), true);
  assert.equal(sanitizer.isTestOrJunkPlace("EPspot Test"), true);
  assert.equal(sanitizer.fixKnownTypos("APOCA Milennium"), "APCOA Millennium");
  assert.equal(sanitizer.isRawCoordinateAddress("59.33088, 18.06811"), true);
  assert.equal(sanitizer.sanitizeAddress("59.33088, 18.06811", "Norrmalm"), "Norrmalm (adress saknas i kartdata)");
  assert.equal(sanitizer.sanitizePlaceName("Area Code 157", undefined, "Sveavägen 10", "Norrmalm", "surface"), "Parkering · Sveavägen 10");
  assert.equal(sanitizer.isForbiddenOfficialRule("Tidsreglerat parkerings-/stoppförbud"), true);
});

test("Deduplicering slår ihop Gallerian & Parkaden och bevarar Södra Gallerian separat", () => {
  const gallerianLocal = { id: "loc-gal", name: "P-hus Gallerian", address: "Regeringsgatan 15", area: "City", lat: 59.3309, lng: 18.0681, kind: "garage", tariff: null, free: false, priceText: "70 kr/tim dag, 35 kr/tim kväll", note: "", source: "local" };
  const gallerianApi = { id: "api-100001", name: "Gallerian, P-Hus", address: "Regeringsgatan 16", area: "Norrmalm", lat: 59.330875, lng: 18.068115, kind: "garage", tariff: null, free: false, priceText: "95 kr/timme", note: "", spaces: 381, source: "api" };
  const sodraGallerian = { id: "api-105321", name: "Södra Gallerian, P-hus", address: "Herkulesgatan 16", area: "Norrmalm", lat: 59.330471, lng: 18.06537, kind: "garage", tariff: null, free: false, priceText: "95 kr/timme", note: "", spaces: 343, source: "api" };
  const gallerianOcm = { id: "ocm-1", name: "P-hus Gallerian", address: "Regeringsgatan 16", area: "Stockholm", lat: 59.33088, lng: 18.06812, kind: "surface", tariff: null, free: false, priceText: "Laddpris okänt", note: "", evSpaces: 40, evConnections: [{ quantity: 40, powerKW: 11, type: "Type 2 (Uttag)", status: "Operativ", currentType: "AC", amps: 0, voltage: 0 }], source: "ocm" };
  const deduped = dedupe.dedupePlacesUnified([gallerianLocal, gallerianApi, sodraGallerian, gallerianOcm]);
  assert.equal(deduped.length, 2, "Gallerian (samt OCM) ska bli 1 post och Södra Gallerian 1 separat post");
  const winner = deduped.find((p) => p.id === "api-100001");
  assert.ok(winner);
  assert.equal(winner.priceText, "95 kr/timme");
  assert.equal(winner.evSpaces, 40);
  assert.ok(winner.priceConflict, "Priskonflikt ska flaggas internt");
});

test("Avståndsreferens: ingen 20 m-klampning", () => {
  assert.equal(distRef.formatDistance(0.005, false), "< 10 m");
  assert.equal(distRef.formatDistance(0.17, false), "170 m");
  assert.equal(distRef.formatDistance(1.24, false), "1,2 km");
});

test("OCM ConnectionTypeID + Tesla + CCS mappas korrekt", () => {
  assert.equal(ev.mapOcmConnectionType(2), "CHAdeMO");
  assert.equal(ev.mapOcmConnectionType(25), "Type 2 (Uttag)");
  assert.equal(ev.mapOcmConnectionType(1036), "Type 2 (Fast kabel)");
  assert.equal(ev.mapOcmConnectionType(27), "Tesla Supercharger");
  assert.equal(ev.normalizeEvConnectorGroup("CCS (Type 2)"), "ccs");
  assert.equal(ev.normalizeEvConnectorGroup("Type 2 (Uttag)"), "type2");
});

test("Single-source filtrering: Garage utan markparkering, Boende utan handikapp, Bil döljer reserverade", () => {
  const surface = { id: "s1", name: "Markplats", address: "Gata 1", area: "S", lat: 59.3, lng: 18.0, kind: "surface", tariff: null, free: false, priceText: "20 kr/tim", note: "", source: "osm" };
  const garage = { id: "g1", name: "P-hus A", address: "Gata 2", area: "S", lat: 59.3, lng: 18.0, kind: "garage", tariff: null, free: false, priceText: "50 kr/tim", note: "", source: "api" };
  const disabled = { id: "d1", name: "Rörelsehindrad", address: "Gata 3", area: "S", lat: 59.3, lng: 18.0, kind: "street", tariff: 2, free: false, priceText: "Taxa 2", note: "", disabledSpaces: 1, source: "stockholm-open-data" };
  const baseCriteria = {
    category: "garage",
    vehicleProfile: "car",
    cleaningSoonOnly: false,
    evConnector: "all",
    evMinPower: 0,
    evOperator: "all",
    evFreeOnly: false,
    residentDistrict: "all",
    areaScope: null,
    limitToArea: false,
    isCleaningSoon: () => false,
    isResidentPlace: (p) => Boolean(p.isResidentPermit),
  };
  const garageOut = filtering.filterPlacesSingleSource([surface, garage, disabled], baseCriteria);
  assert.deepEqual(garageOut.map((p) => p.id), ["g1"]);

  const carAllOut = filtering.filterPlacesSingleSource([surface, garage, disabled], { ...baseCriteria, category: "all" });
  assert.equal(carAllOut.some((p) => p.id === "d1"), false, "Bilprofilen får inte visa reserverade PRH-platser");

  const residentOut = filtering.filterPlacesSingleSource([surface, garage, disabled], { ...baseCriteria, category: "resident" });
  assert.equal(residentOut.length, 0, "Boende får inte innehålla handikapp-platser");
});

test("Sökintent och stavningsförslag: Tariff 1 & Sodermaln -> Södermalm", () => {
  assert.deepEqual(search.detectSearchIntent("Tariff 1"), { kind: "category", category: 1 });
  assert.deepEqual(search.detectSearchIntent("Taxa 3"), { kind: "category", category: 3 });
  assert.equal(search.suggestDidYouMean("Sodermaln"), "Södermalm");
  assert.equal(search.suggestDidYouMean("Märsta"), null);
  assert.equal(search.suggestDidYouMean("Marsta"), null);
  const parsed = links.parseDeepLink("?tariff=1&q=City");
  assert.equal(parsed.tariff, 1);
  assert.equal(parsed.query, "City");
});

test("API visitorPrices Gallerian: 95 kr dagtid, 75 kr kväll och natt, dygn 425 kr", () => {
  const gallery = {
    id: "api-100001", name: "Gallerian, P-Hus", address: "Regeringsgatan 15", area: "Norrmalm", lat: 59.3309, lng: 18.0681,
    kind: "garage", tariff: null, free: false, priceText: "95 kr/timme", note: "", source: "api", spaces: 381,
    visitorPrices: [
      { nameSv: "Besöksparkering", nameEn: "Visitor parking", amount: 95, unit: "hour", startHour: 8, endHour: 19, days: "all", activeText: "Alla dagar 08–19" },
      { nameSv: "Kvällsparkering", nameEn: "Evening parking", amount: 75, unit: "evening", startHour: 19, endHour: 1, days: "all", activeText: "Alla dagar 19–01" },
      { nameSv: "Nattparkering", nameEn: "Night parking", amount: 75, unit: "night", startHour: 1, endHour: 8, days: "all", activeText: "Alla dagar 01–08" },
      { nameSv: "Dygnsparkering", nameEn: "24 hour parking", amount: 425, unit: "day", startHour: 0, endHour: 0, days: "all" },
    ],
  };
  const day = priceNow.resolvePriceNow(gallery, new Date(2026, 11, 17, 10, 0));
  const evening = priceNow.resolvePriceNow(gallery, new Date(2026, 11, 17, 20, 0));
  const night = priceNow.resolvePriceNow(gallery, new Date(2026, 11, 18, 2, 0));
  assert.equal(day.labelSv, "95 kr/tim just nu");
  assert.ok(evening.labelSv.startsWith("75 kr") && evening.labelSv.includes("kväll"));
  assert.ok(night.labelSv.startsWith("75 kr") && night.labelSv.includes("natt"));
  assert.equal(day.sortRank > 10, true);
  assert.ok(day.ordinarySv.includes("425 kr"));
});

test("Rörelsehindrad med taxa 2: gratis med PRH-tillstånd i kväll – samma svar i pris, kort och betalguide", () => {
  const disabled = {
    id: "prh-holland", name: "Parkering för rörelsehindrade", address: "Holländargatan", area: "Stockholms stad · Norrmalm", lat: 59.338, lng: 18.058,
    kind: "street", tariff: 2, free: false, priceText: "Taxa 2: 31 kr/tim 07–21, 20 kr/tim övrig tid", note: "", disabledSpaces: 1, source: "stockholm-open-data",
  };
  const info = priceNow.resolvePriceNow(disabled, new Date(2026, 11, 17, 23, 0));
  assert.equal(info.status, "free_verified");
  assert.equal(info.labelSv, "Gratis med PRH-tillstånd");
  assert.equal(info.labelEn, "Free with disabled permit");
  assert.ok(/giltigt PRH-tillstånd/.test(info.ordinarySv));
  assert.ok(!/31 kr|20 kr/.test(info.ordinarySv), "Vanlig biltaxa får inte visas som pris för PRH-platsen");
  const guide = paymentApps.resolveParkingPaymentGuide(disabled, 2, false);
  assert.equal(guide.free, true, "Betalguiden ska ge samma svar som priset");
  assert.equal(guide.apps.length, 0);
  assert.ok(/PRH-tillstånd/.test(guide.headline));
  assert.ok(!/boende/i.test(guide.note), "Boendeinfo får inte visas för reserverad plats");
});

test("OSM-rörelsehindrad gratis är osäker, inte verifierad gratis", () => {
  const osmDisabled = {
    id: "osm-prh", name: "Rörelsehindrad", address: "Testgatan 1", area: "Stockholm", lat: 59.33, lng: 18.06,
    kind: "street", tariff: null, free: true, priceText: "Avgiftsfri enligt OpenStreetMap", note: "", disabledSpaces: 1, source: "osm-disabled",
  };
  const info = priceNow.resolvePriceNow(osmDisabled);
  assert.equal(info.status, "free_unverified");
});

test("EV-laddpris: 3 kr/kWh tolkas, gratis laddning rankas före känd kWh-pris och okänt sist", () => {
  const parsed = ev.parseEvUsageCost("3 kr/kWh", false);
  assert.equal(parsed.known, true);
  assert.equal(parsed.amount, 3);
  assert.equal(parsed.unit, "kWh");
  const mk = (id, evUsageCost, extra = {}) => ({
    id, name: "Laddstation", address: "Gata", area: "S", lat: 59.33, lng: 18.06, kind: "surface", tariff: null, free: false, priceText: "", note: "",
    evSpaces: 2, evConnections: [{ quantity: 2, powerKW: 22, type: "Type 2 (Uttag)", status: "Operativ", currentType: "AC", amps: 32, voltage: 400 }],
    evUsageCost, source: "ocm", ...extra,
  });
  const free = priceNow.resolvePriceNow(mk("ev-free", "Gratis"));
  const paid = priceNow.resolvePriceNow(mk("ev-paid", "3 kr/kWh"));
  const unknown = priceNow.resolvePriceNow(mk("ev-unknown", undefined));
  assert.equal(free.status, "free_verified");
  assert.ok(paid.labelSv.includes("3 kr/kWh"));
  assert.equal(unknown.status, "unknown");
  assert.ok(free.sortRank < paid.sortRank);
  assert.ok(paid.sortRank < unknown.sortRank);
});

test("Deduplicering: samma gaturegel på samma gata slås ihop, olika gator inom 25 m behålls", () => {
  const base = { kind: "street", tariff: null, free: false, priceText: "P-avgift endast besök", note: "", spaces: 2, source: "stockholm-open-data" };
  const h1 = { ...base, id: "h1", name: "Heleneborgsgatan", address: "Heleneborgsgatan 1", area: "Södermalm", lat: 59.3187, lng: 18.0329, serviceText: "Städning tisdag 00:00–06:00" };
  const h2 = { ...base, id: "h2", name: "Heleneborgsgatan", address: "Heleneborgsgatan 12", area: "Södermalm", lat: 59.3192, lng: 18.0331, serviceText: "Städning tisdag 00:00–06:00" };
  const v1 = { ...base, id: "v1", name: "Varvsgatan", address: "Varvsgatan 4", area: "Södermalm", lat: 59.3195, lng: 18.0334, serviceText: "Städning tisdag 00:00–06:00" };
  const merged = dedupe.dedupePlacesUnified([h1, h2]);
  assert.equal(merged.length, 1, "Samma gata och samma regel ska bli en post");
  const separate = dedupe.dedupePlacesUnified([h1, v1]);
  assert.equal(separate.length, 2, "Olika gator inom 25 m ska inte slås ihop");
});

test("Deduplicering: \"P hus\"-skiljetecken normaliseras och API-vinnare ärver inte lokal taxa", () => {
  const local = { id: "loc", name: "P hus Gallerian", address: "Regeringsgatan 15", area: "City", lat: 59.3309, lng: 18.0681, kind: "garage", tariff: 1, free: false, priceText: "Taxa 1", note: "", spaces: 381, source: "local" };
  const api = { id: "api", name: "Gallerian P-Hus", address: "Regeringsgatan 15", area: "Norrmalm", lat: 59.3309, lng: 18.0681, kind: "garage", tariff: null, free: false, priceText: "95 kr/timme", note: "", spaces: 381, source: "api" };
  const out = dedupe.dedupePlacesUnified([local, api]);
  assert.equal(out.length, 1);
  assert.equal(out[0].id, "api");
  assert.equal(out[0].tariff, null, "API-platsen ska inte ärva lokal taxa");
  assert.equal(out[0].priceText, "95 kr/timme");
  assert.ok(out[0].priceConflict);
});

test("Djuplänk: referens och område bevaras och beskrivning byggs för delning", () => {
  const url = links.buildDeepLinkUrl("https://nrnworld.one/ParkiSthlm/", {
    category: 1,
    area: "Södermalm",
    reference: { lat: 59.319, lng: 18.071, label: "Medborgarplatsen" },
  });
  const parsed = links.parseDeepLink(url.split("?")[1]);
  assert.equal(parsed.tariff, 1);
  assert.equal(parsed.area, "Södermalm");
  assert.equal(parsed.reference?.label, "Medborgarplatsen");
  assert.ok(links.buildShareDescription(false, "Gallerian", "Regeringsgatan 15", "95 kr/tim").includes("Gallerian"));
  assert.ok(links.buildShareDescription(false).includes("Stockholm"));
  assert.ok(links.buildShareTitle(false, "Gallerian").includes("ParkiSthlm"));
});

test("Djuplänk: EV-filter, rensning, sortering och boendeområde bevaras i delad vy", () => {
  const url = links.buildDeepLinkUrl("https://nrnworld.one/ParkiSthlm/", {
    category: "ev",
    sort: "power",
    cleaning: true,
    evPower: 50,
    evConnector: "tesla",
    evOperator: "Tesla",
    evFree: true,
    includeRestricted: true,
    reference: { lat: 59.33164, lng: 18.06353, label: "Drottninggatan 33" },
  });
  const parsed = links.parseDeepLink(url.split("?")[1]);
  assert.equal(parsed.filter, "ev");
  assert.equal(parsed.sort, "power");
  assert.equal(parsed.cleaning, true);
  assert.equal(parsed.evPower, 50);
  assert.equal(parsed.evConnector, "tesla");
  assert.equal(parsed.evOperator, "Tesla");
  assert.equal(parsed.evFree, true);
  assert.equal(parsed.includeRestricted, true);
  assert.equal(parsed.reference?.label, "Drottninggatan 33");
  const resident = links.parseDeepLink(links.buildDeepLinkUrl("https://nrnworld.one/ParkiSthlm/", { category: "resident", residentDistrict: "Södermalm", area: "Södermalm" }).split("?")[1]);
  assert.equal(resident.residentDistrict, "Södermalm");
});

test("MC-pris: taxa 11–15 och avgiftsfri används – vanlig biltaxa (taxa 1/2) visas aldrig som MC-pris", () => {
  const base = { id: "mc", name: "MC-parkering", address: "Gata", area: "S", lat: 59.33, lng: 18.06, kind: "street", tariff: null, mcSpaces: 1, source: "stockholm-open-data", note: "" };
  const even = new Date(2026, 11, 17, 20, 30);
  const stray = { ...base, free: false, mcTariff: null, priceText: "Taxa enligt Stockholms stad: taxa 1: 55 kr/tim alla dagar 00-24" };
  const strayInfo = priceNow.resolvePriceNow(stray, even);
  assert.equal(strayInfo.status, "unknown");
  assert.equal(strayInfo.labelSv, "MC-pris okänt");
  assert.equal(strayInfo.sortRank, 99999);
  const freeMc = { ...base, free: true, mcTariff: null, priceText: "Taxa enligt Stockholms stad: avgiftsfri" };
  assert.equal(priceNow.resolvePriceNow(freeMc, even).status, "free_verified");
  const mc11 = { ...base, free: false, mcTariff: 11, priceText: "Taxa 11" };
  assert.equal(priceNow.resolvePriceNow(mc11, even).labelSv, "13,75 kr/tim just nu");
  const mc12 = { ...base, free: false, mcTariff: 12, priceText: "Taxa 12" };
  assert.equal(priceNow.resolvePriceNow(mc12, even).labelSv, "7,75 kr/tim just nu");
  assert.equal(priceNow.resolvePriceNow(mc12, new Date(2026, 11, 19, 20, 30)).labelSv, "5 kr/tim just nu");
});

test("Garage ärver aldrig gatans taxa: Parkaden-liknande garage utan eget pris blir Pris okänt", () => {
  const parkaden = { id: "parkaden", name: "P-hus Parkaden / MOOD Stockholm", address: "Regeringsgatan 55", area: "City", lat: 59.3346, lng: 18.0684, kind: "garage", tariff: 1, free: false, priceText: "Pris ej rapporterat", note: "", spaces: 800, source: "local" };
  const info = priceNow.resolvePriceNow(parkaden, new Date(2026, 11, 17, 12, 0));
  assert.equal(info.status, "unknown");
  assert.equal(info.labelSv, "Pris okänt");
  assert.equal(info.labelEn, "Price unknown");
  const pricedGarage = { ...parkaden, id: "priced", priceText: "75 kr/tim" };
  assert.equal(priceNow.resolvePriceNow(pricedGarage).amountNowKr, 75);
  for (const text of ["75 kr/timme", "75 SEK/h", "75,50 kr/tim"]) {
    assert.equal(priceNow.resolvePriceNow({ ...parkaden, priceText: text }).status, "paid", text);
  }
  for (const text of ["75–95 kr/tim", "75 kr/tim dagtid", "2 kr/kWh"]) {
    assert.equal(priceNow.resolvePriceNow({ ...parkaden, priceText: text }).status, "unknown", text);
  }
  assert.ok(!/\d+\s*(?:kr|SEK)\b/i.test(`${info.labelSv} ${info.labelEn} ${info.ordinarySv} ${info.ordinaryEn}`), "Parkadens pris får aldrig gissas");
  const apiGarage = { ...parkaden, id: "api-x", name: "Garage X", source: "api", operator: "Stockholm Parkering" };
  assert.equal(priceNow.resolvePriceNow(apiGarage).status, "unknown");
});

test("Deduplicering: Klara Östra 4, Birger Jarlsgatan 6 och Zenit/OCM/NOBIL blir en post var", () => {
  const base = { kind: "garage", tariff: null, free: false, note: "", area: "Norrmalm" };
  const osmKyrka = { ...base, id: "osm-1440775371", name: "Klara Östra Kyrkogata 4", address: "Stockholm (adress saknas i kartdata)", lat: 59.33091, lng: 18.06323, priceText: "Avgift enligt OpenStreetMap", source: "osm" };
  const apiKyrka = { ...base, id: "api-104553", name: "Brunkebergsfaret-Stena", address: "Klara Östra Kyrkogata 4", lat: 59.3309, lng: 18.06312, priceText: "95 kr/tim", spaces: 14, source: "api" };
  const kyrka = dedupe.dedupePlacesUnified([osmKyrka, apiKyrka]);
  assert.equal(kyrka.length, 1);
  assert.equal(kyrka[0].id, "api-104553");
  assert.equal(kyrka[0].priceText, "95 kr/tim");
  assert.equal(kyrka[0].spaces, 14);

  const osmBirger = { ...base, id: "osm-birger", name: "Birger Jarlsgatan 6", address: "Stockholm (adress saknas i kartdata)", lat: 59.33436, lng: 18.07536, priceText: "Avgift enligt OpenStreetMap", source: "osm" };
  const nobilBirger = { id: "nobil-74531", name: "Birger Jarlsgatan 6", address: "Birger Jarlsgatan 6", area: "Stockholm", lat: 59.33434, lng: 18.07535, kind: "surface", tariff: null, free: false, priceText: "Laddpris okänt", note: "", evCharging: true, source: "nobil" };
  const birger = dedupe.dedupePlacesUnified([osmBirger, nobilBirger]);
  assert.equal(birger.length, 1, "Två stavningar av samma adress ska bli en post");
  assert.equal(birger[0].evSpaces, undefined, "NOBIL:s aggregerade siffra blir inget uttagsantal");

  const osmZenit = { ...base, id: "osm-zenit", name: "Zenit", address: "Nära Klara norra kyrkogata", lat: 59.33288, lng: 18.05977, priceText: "Avgift enligt OpenStreetMap", source: "osm" };
  const ocmKlara = { id: "ocm-242590", name: "Klara Norra Kyrkogata 14", address: "Klara Norra Kyrkogata 14", area: "Stockholm", lat: 59.33285, lng: 18.05969, kind: "surface", tariff: null, free: false, priceText: "Laddpris okänt", note: "", evCharging: true, evConnections: [{ quantity: 41, powerKW: 22, type: "Type 2 (Uttag)", status: "Status okänd", currentType: "AC", amps: 32, voltage: 400 }], source: "ocm" };
  const nobilKlara = { id: "nobil-9485", name: "Klara Norra Kyrkogata 14", address: "Klara Norra Kyrkogata 14", area: "Stockholm", lat: 59.33285, lng: 18.05969, kind: "surface", tariff: null, free: false, priceText: "Laddpris okänt", note: "", evCharging: true, source: "nobil" };
  const klara = dedupe.dedupePlacesUnified([osmZenit, ocmKlara, nobilKlara]);
  assert.equal(klara.length, 1, "Zenit, OCM och NOBIL på Klara Norra 14 ska bli en post");
  assert.equal(klara[0].kind, "garage");
  assert.equal(klara[0].evSpaces, 41);
});

test("Deduplicering: Gallerian-kapacitet 827 från OSM vinner aldrig över API:s 381 och uttag dubbelräknas inte", () => {
  const api = { id: "api-100001", name: "Gallerian, P-Hus", address: "Regeringsgatan 16 & 17", area: "Norrmalm", lat: 59.33087, lng: 18.06811, kind: "garage", tariff: null, free: false, priceText: "95 kr/tim", note: "", spaces: 381, source: "api" };
  const osm1 = { id: "osm-512538843", name: "Gallerian", address: "Stockholm (adress saknas i kartdata)", area: "Stockholm", lat: 59.330753, lng: 18.06806, kind: "garage", tariff: null, free: false, priceText: "Avgift enligt OpenStreetMap", note: "", spaces: 827, source: "osm" };
  const ocmA = { id: "ocm-g1", name: "P-hus Gallerian", address: "Regeringsgatan 15", area: "Stockholm", lat: 59.33088, lng: 18.0681, kind: "garage", tariff: null, free: false, priceText: "Laddpris okänt", note: "", evCharging: true, evConnections: [{ quantity: 35, powerKW: 3.7, type: "Okänt uttag", status: "Status okänd", currentType: "AC", amps: 16, voltage: 230 }], source: "ocm" };
  const ocmDup = { ...ocmA, id: "ocm-g2", evConnections: [{ quantity: 35, powerKW: 3.7, type: "Okänt uttag", status: "Status okänd", currentType: "AC", amps: 16, voltage: 230 }] };
  const out = dedupe.dedupePlacesUnified([api, osm1, ocmA, ocmDup]);
  assert.equal(out.length, 1);
  assert.equal(out[0].spaces, 381, "OSM:s 827 får inte ersätta API:s 381");
  assert.equal(out[0].evSpaces, 35, "Samma uttagslista från två OCM-poster får inte dubbelräknas");
});

test("Filter: kategorier läcker inte – gata utan laddning, boende utan besök/elbil, PRH/MC utan garage, Gratis för Bil utan osäker OSM-gratis", () => {
  const base = { address: "Gata 1", area: "S", lat: 59.33, lng: 18.06, tariff: null, free: false, priceText: "20 kr/tim", note: "", source: "stockholm-open-data" };
  const evStreet = { ...base, id: "evst", name: "Laddgata", kind: "street", evCharging: true, evConnections: [{ quantity: 2, powerKW: 22, type: "Type 2 (Uttag)", status: "Okänd" }] };
  const garage = { ...base, id: "garage", name: "Garage", kind: "garage", disabledSpaces: 2, mcSpaces: 2, priceText: "95 kr/tim", source: "api" };
  const disabled = { ...base, id: "dis", name: "PRH", kind: "street", disabledSpaces: 1, tariff: 1, priceText: "Taxa 1: 55 kr/tim", isResidentPermit: false };
  const mc = { ...base, id: "mc", name: "MC", kind: "street", mcSpaces: 1, mcTariff: 13, priceText: "Taxa 13", isResidentPermit: false };
  const visitor = { ...base, id: "vis", name: "P-avgift endast besök", typeLabel: "P-avgift endast besök", kind: "street", tariff: 2, priceText: "Taxa 2: 31 kr/tim, Boende: 1100 kr/månad eller 75 kr/dygn", isResidentPermit: true };
  const resident = { ...base, id: "res", name: "P Avgift, boende", typeLabel: "P Avgift, boende", kind: "street", tariff: 2, priceText: "Taxa 2: 31 kr/tim, Boende: 1100 kr/månad eller 75 kr/dygn", isResidentPermit: true };
  const evResident = { ...resident, id: "evres", evCharging: true, evConnections: [{ quantity: 2, powerKW: 11, type: "Type 2 (Uttag)", status: "Okänd" }] };
  const osmFree = { ...base, id: "osmfree", name: "Gatu", kind: "street", free: true, verifiedFree: false, priceText: "Avgiftsfri enligt OpenStreetMap", source: "osm" };
  const offFree = { ...base, id: "offfree", name: "Avgf", kind: "street", free: true, verifiedFree: true, priceText: "Taxa enligt Stockholms stad: avgiftsfri" };
  const criteria = {
    category: "all", vehicleProfile: "car", cleaningSoonOnly: false, evConnector: "all", evMinPower: 0, evOperator: "all", evFreeOnly: false,
    residentDistrict: "all", areaScope: null, limitToArea: false, isCleaningSoon: () => false, isResidentPlace: (p) => Boolean(p.isResidentPermit),
  };
  const all = [evStreet, garage, disabled, mc, visitor, resident, evResident, osmFree, offFree];
  assert.deepEqual(filtering.filterPlacesSingleSource(all, { ...criteria, category: "street" }).map((p) => p.id).sort(), ["offfree", "res", "vis"], "Gata: bara ren gatuparkering (laddning, garage, PRH och MC har egna val)");
  assert.deepEqual(filtering.filterPlacesSingleSource(all, { ...criteria, category: "resident" }).map((p) => p.id), ["res"], "Boende: utan besök, laddning eller garage");
  assert.deepEqual(filtering.filterPlacesSingleSource(all, { ...criteria, category: "disabled" }).map((p) => p.id), ["dis"], "Rörelsehindrad: utan garage");
  assert.deepEqual(filtering.filterPlacesSingleSource(all, { ...criteria, category: "mc" }).map((p) => p.id), ["mc"], "MC: utan garage");
  const freeCar = filtering.filterPlacesSingleSource(all, { ...criteria, category: "free" }).map((p) => p.id);
  assert.deepEqual(freeCar, ["offfree"], "Gratis med Bilprofil ska bara visa verifierad gratis, inte osäker OSM");
  const freeMc = filtering.filterPlacesSingleSource(all, { ...criteria, category: "free", vehicleProfile: "mc" }).map((p) => p.id);
  assert.ok(freeMc.includes("offfree") && freeMc.includes("osmfree"), "Andra profiler får se osäker gratis (markerad)");
});


test("Kategori + område kombineras: Garage inom Sveavägen-området, aldrig garage i Tensta/Farsta", () => {
  const base = { area: "Norrmalm", tariff: null, free: false, priceText: "95 kr/tim", note: "", source: "api" };
  const garageNear = { ...base, id: "g-near", name: "Konserthusgaraget", address: "Sveavägen 17", lat: 59.3349, lng: 18.0632, kind: "garage" };
  const garageFar = { ...base, id: "g-far", name: "Tensta garage", address: "Tenstagången 1", area: "Tensta", lat: 59.394, lng: 17.901, kind: "garage" };
  const streetNear = { ...base, id: "s-near", name: "Sveavägen", address: "Sveavägen", lat: 59.3355, lng: 18.0635, kind: "street", tariff: 1, priceText: "Taxa 1", source: "stockholm-open-data" };
  const criteria = {
    category: "garage", vehicleProfile: "car", cleaningSoonOnly: false, evConnector: "all", evMinPower: 0,
    evOperator: "all", evFreeOnly: false, residentDistrict: "all",
    areaScope: { center: [59.335, 18.063], radiusKm: 1.15 }, limitToArea: true,
    isCleaningSoon: () => false, isResidentPlace: (place) => Boolean(place.isResidentPermit),
  };
  const all = [garageNear, garageFar, streetNear];
  // Område först, sedan Garage – och Garage först, sedan område: samma kriterier,
  // samma resultat. Bara garaget i området, aldrig Tensta och aldrig gatan.
  assert.deepEqual(filtering.filterPlacesSingleSource(all, criteria).map((place) => place.id), ["g-near"]);
  assert.deepEqual(filtering.filterPlacesSingleSource(all, { ...criteria }).map((place) => place.id), ["g-near"]);
  // Utan område ger Garage båda garagen; med område + Gata bara gatan i området.
  assert.deepEqual(
    filtering.filterPlacesSingleSource(all, { ...criteria, limitToArea: false, areaScope: null }).map((place) => place.id).sort(),
    ["g-far", "g-near"],
  );
  assert.deepEqual(filtering.filterPlacesSingleSource(all, { ...criteria, category: "street" }).map((place) => place.id), ["s-near"]);
});

test("Gratis + Elbil kombineras: gratis nu, gratis laddning och ingår i p-avgift – betalt/betalt och konflikt ute", () => {
  const night = new Date(2026, 11, 19, 2, 0); // Lördag 02:00, taxa 3 är gratis
  const base = { address: "Gata 1", area: "Norrmalm", lat: 59.335, lng: 18.063, note: "", source: "api" };
  const conn = (powerKW) => [{ quantity: 2, powerKW, type: "Type 2 (Uttag)", status: "Operativ" }];
  const freeParkingEv = { ...base, id: "free-ev", name: "Gratisgata laddning", kind: "street", tariff: 3, free: false, priceText: "Taxa 3", evCharging: true, evConnections: conn(22), source: "stockholm-open-data" };
  const freeCharging = { ...base, id: "free-charge", name: "Garage gratis laddning", kind: "garage", tariff: null, free: false, priceText: "95 kr/tim", evCharging: true, evConnections: conn(22), evUsageCost: "Gratis" };
  const included = { ...base, id: "included", name: "Garage ingår", kind: "garage", tariff: null, free: false, priceText: "95 kr/tim", evCharging: true, evConnections: conn(150), evUsageCost: "Included in parking fee" };
  const paidPaid = { ...base, id: "paid-paid", name: "Garage betalt", kind: "garage", tariff: null, free: false, priceText: "95 kr/tim", evCharging: true, evConnections: conn(150), evUsageCost: "4 kr/kWh" };
  const freeNoEv = { ...base, id: "free-noev", name: "Gratisgata", kind: "street", tariff: 3, free: false, priceText: "Taxa 3", source: "stockholm-open-data" };
  const conflictEv = { ...freeParkingEv, id: "conflict-ev", name: "Holländargatan", priceConflict: { winnerPrice: "Taxa 3", otherSources: [{ source: "Stockholms stad", price: "Taxa 1" }] } };
  const criteria = {
    category: "ev", freeOnly: true, vehicleProfile: "car", cleaningSoonOnly: false, evConnector: "all", evMinPower: 0,
    evOperator: "all", evFreeOnly: false, residentDistrict: "all", areaScope: null, limitToArea: false,
    now: night, isCleaningSoon: () => false, isResidentPlace: (place) => Boolean(place.isResidentPermit),
  };
  const all = [freeParkingEv, freeCharging, included, paidPaid, freeNoEv, conflictEv];
  assert.deepEqual(
    filtering.filterPlacesSingleSource(all, criteria).map((place) => place.id).sort(),
    ["free-charge", "free-ev", "included"],
    "Gratis + Elbil: gratis parkering nu, gratis laddning och ingår i p-avgift",
  );
  // Elbil ensam visar alla laddplatser, även betalt/betalt.
  assert.equal(filtering.filterPlacesSingleSource(all, { ...criteria, freeOnly: false }).length, 5);
  // Gratis laddning-filtret och minst 150 kW fungerar ihop med kombinationen.
  assert.deepEqual(
    filtering.filterPlacesSingleSource(all, { ...criteria, evFreeOnly: true }).map((place) => place.id).sort(),
    ["free-charge", "included"],
  );
  assert.deepEqual(
    filtering.filterPlacesSingleSource(all, { ...criteria, evMinPower: 150 }).map((place) => place.id),
    ["included"],
  );
});

test("Priskonflikt Taxa 3 mot Taxa 1 på natten: pris osäkert, aldrig gratis i rubrik, filter eller sortering", () => {
  const night = new Date(2026, 11, 19, 2, 0);
  const holland = {
    id: "holland", name: "Holländargatan", address: "Holländargatan", area: "Norrmalm", lat: 59.338, lng: 18.058,
    kind: "street", tariff: 3, free: false, priceText: "Taxa 3", note: "", source: "stockholm-open-data",
    priceConflict: { winnerPrice: "Taxa 3", otherSources: [{ source: "Stockholms stad", price: "Taxa 1" }] },
  };
  const info = priceNow.resolvePriceNow(holland, night);
  assert.equal(info.status, "unknown");
  assert.equal(info.priceUncertain, true);
  assert.ok(info.labelSv.startsWith("Pris osäkert"));
  assert.ok(info.labelEn.startsWith("Price uncertain"));
  assert.ok(info.sortRank > 1000, "Osäkert pris får inte sorteras som gratis");
  const criteria = {
    category: "free", vehicleProfile: "car", cleaningSoonOnly: false, evConnector: "all", evMinPower: 0,
    evOperator: "all", evFreeOnly: false, residentDistrict: "all", areaScope: null, limitToArea: false,
    now: night, isCleaningSoon: () => false, isResidentPlace: (place) => Boolean(place.isResidentPermit),
  };
  assert.equal(filtering.filterPlacesSingleSource([holland], criteria).length, 0, "Konfliktplats får inte ingå i Gratis");
  // Samma gata utan konflikt är gratis på natten (taxa 3) – konflikten är det som stoppar.
  const clean = { ...holland, id: "clean", priceConflict: undefined };
  assert.equal(priceNow.resolvePriceNow(clean, night).status, "free_verified");
  assert.equal(filtering.filterPlacesSingleSource([clean], criteria).length, 1);
  // Även motstridiga betaltaxor måste visas som osäkra.
  const paidConflict = { ...holland, id: "paid", tariff: 1, priceText: "Taxa 1", priceConflict: { winnerPrice: "Taxa 1", otherSources: [{ source: "Stockholms stad", price: "Taxa 3" }] } };
  assert.equal(priceNow.resolvePriceNow(paidConflict, night).status, "unknown");
  assert.equal(priceNow.resolvePriceNow(paidConflict, night).priceUncertain, true);
});

test("Konserthusgaraget: nattpris 75 kr/natt kl 02, kvällspris kl 20, timpris dagtid", () => {
  const konserthus = {
    id: "konserthus", name: "Konserthusgaraget", address: "Sveavägen 17", area: "Norrmalm", lat: 59.3349, lng: 18.0632,
    kind: "garage", tariff: null, free: false, priceText: "95 kr/timme", note: "", source: "api",
    visitorPrices: [
      { nameSv: "Besöksparkering", nameEn: "Visitor parking", amount: 95, unit: "hour", startHour: 0, endHour: 24, days: "all", activeText: "Alla dagar 00:00-24:00" },
      { nameSv: "Kvällsparkering", nameEn: "Evening parking", amount: 75, unit: "evening", startHour: 19, endHour: 1, days: "all", activeText: "Alla dagar 1900-0100" },
      { nameSv: "Nattparkering", nameEn: "Night parking", amount: 75, unit: "night", startHour: 1, endHour: 8, days: "all", activeText: "Alla dagar 01:00-08:00" },
    ],
  };
  assert.equal(priceNow.resolvePriceNow(konserthus, new Date(2026, 11, 19, 2, 0)).labelSv, "75 kr/natt just nu");
  assert.equal(priceNow.resolvePriceNow(konserthus, new Date(2026, 11, 19, 20, 0)).labelSv, "75 kr/kväll just nu");
  assert.equal(priceNow.resolvePriceNow(konserthus, new Date(2026, 11, 19, 12, 0)).labelSv, "95 kr/tim just nu");
});

test("Engelska skräpnamn normaliseras på svenska och Typ 2 visas på svenska", () => {
  assert.equal(sanitizer.fixKnownTypos("Open Air Station Car Park"), "Stationsparkering (markparkering)");
  assert.equal(sanitizer.fixKnownTypos("Parking For Hospital Visitors"), "Parkering för sjukhusbesökare");
  assert.equal(sanitizer.fixKnownTypos("6 Cars Approx Pay Parking"), "Avgiftsparkering, ca 6 platser");
  assert.equal(sanitizer.fixKnownTypos("Ralambshovskolan parking"), "Ralambshovskolan parkering");
  assert.equal(ev.localizeEvType("Type 2 (Uttag)", false), "Typ 2 (uttag)");
  assert.equal(ev.localizeEvType("Type 2 (Uttag)", true), "Type 2 (Socket)");
});

test("Gratis + Elbil: vanlig besöksanläggning med PRH-platser är inte gratis med PRH-tillstånd", () => {
  const night = new Date(2026, 11, 19, 2, 0);
  // API-anläggning (t.ex. Norr Mälarstrand) med några PRH-platser, betald parkering och betald laddning.
  const facility = {
    id: "api-201569", name: "Norr Mälarstrand", address: "Norr Mälarstrand M.em. 2-80", area: "Kungsholmen", lat: 59.3266, lng: 18.0416,
    kind: "surface", tariff: null, free: false, priceText: "30 kr/tim", note: "", source: "api",
    disabledSpaces: 4, evCharging: true, evPriceText: "3 kr/kWh",
    evConnections: [{ quantity: 4, powerKW: 22, type: "Type 2 (Uttag)", status: "Operativ" }],
    visitorPrices: [{ nameSv: "Besöksparkering", nameEn: "Visitor parking", amount: 30, unit: "hour", startHour: 0, endHour: 24, days: "all" }],
  };
  const info = priceNow.resolvePriceNow(facility, night);
  assert.equal(info.status, "paid", "En besöksanläggning med PRH-platser ska visa sitt vanliga besökspris");
  assert.equal(info.labelSv, "30 kr/tim just nu");
  assert.ok(!/PRH/.test(info.labelSv));
  // Garaget med laddning som ingår i parkeringsavgiften är däremot gratis laddning.
  const included = { ...facility, id: "included", name: "P-hus 3514", kind: "garage", disabledSpaces: undefined, priceText: "Pris ej rapporterat", source: "ocm", visitorPrices: undefined, evUsageCost: "Included in parking fee", evPriceText: undefined };
  const criteria = {
    category: "ev", freeOnly: true, vehicleProfile: "car", cleaningSoonOnly: false, evConnector: "all", evMinPower: 0,
    evOperator: "all", evFreeOnly: false, residentDistrict: "all", areaScope: null, limitToArea: false,
    now: night, isCleaningSoon: () => false, isResidentPlace: (p) => Boolean(p.isResidentPermit),
  };
  assert.deepEqual(filtering.filterPlacesSingleSource([facility, included], criteria).map((p) => p.id), ["included"]);
  // Bilprofilen ska inte heller visa anläggningen som reserverad PRH-plats i kategorin Rörelsehindrad.
  assert.equal(filtering.filterPlacesSingleSource([facility], { ...criteria, category: "disabled", freeOnly: false }).length, 0);
  // I kategorin Alla visas den som vanlig parkering.
  assert.equal(filtering.filterPlacesSingleSource([facility], { ...criteria, category: "all", freeOnly: false }).length, 1);
});

test("NOBIL-koder och engelska skräpnamn tvättas, Viking P-Hus blir en post", () => {
  assert.equal(sanitizer.stripFacilityCode("Vallgossen garage 105192"), "Vallgossen garage");
  assert.equal(sanitizer.stripFacilityCode("Magasin 2, 205351"), "Magasin 2");
  assert.equal(sanitizer.stripFacilityCode("Viking P-Hus 101710"), "Viking P-Hus");
  assert.equal(sanitizer.fixKnownTypos("JOLT STO00900"), "JOLT");
  assert.equal(sanitizer.fixKnownTypos("Jolt Sweden Djurgårdsslätten 94"), "JOLT");
  assert.equal(sanitizer.fixKnownTypos("Jolt Sweden 300KW Raseborgsgatan 2"), "JOLT");
  assert.equal(sanitizer.fixKnownTypos("6 Cars Approx., Pay Parkering"), "Avgiftsparkering, ca 6 platser");
  assert.equal(sanitizer.isTestOrJunkPlace("Parkering 2"), true);
  assert.equal(sanitizer.isTestOrJunkPlace("Parking 2"), true);
  assert.equal(sanitizer.isTestOrJunkPlace("6 Cars Approx."), true);
  assert.equal(sanitizer.fixKnownTypos("Tegelvikshamnen (går Ej Att Förboka P-Plats)"), "Tegelvikshamnen");
  const baseGarage = { kind: "garage", tariff: null, free: false, note: "", area: "Södermalm" };
  const apiViking = { ...baseGarage, id: "api-101710", name: "Viking P-Hus", address: "Tegelvikshamnen", lat: 59.3156, lng: 18.0961, priceText: "30 kr/tim", source: "api" };
  const nobilViking = { ...baseGarage, id: "nobil-SWE_74597", name: "Viking P-Hus", address: "Tegelvikshamnen", lat: 59.3175, lng: 18.0904, priceText: "Laddpris okänt", evCharging: true, source: "nobil" };
  const merged = dedupe.dedupePlacesUnified([apiViking, nobilViking]);
  assert.equal(merged.length, 1, "Samma garage med samma namn inom 600 m ska bli en post");
  assert.equal(merged[0].id, "api-101710");
});

test("Dataskräp i underrubriker: föreskriftstyper, ortsnamn i versaler, saknad adress och Typ 2 uttag", () => {
  assert.equal(sanitizer.normalizeRuleTypeLabel("P Avgift, boende"), "Boendeparkering, avgift");
  assert.equal(sanitizer.normalizeRuleTypeLabel("P Avgift boende"), "Boendeparkering, avgift");
  assert.equal(sanitizer.normalizeRuleTypeLabel("Avgift boende"), "Boendeparkering, avgift");
  assert.equal(sanitizer.normalizeRuleTypeLabel("Avgift, boende"), "Boendeparkering, avgift");
  assert.equal(sanitizer.normalizeRuleTypeLabel("P avgift endast besök"), "Besöksparkering, avgift");
  assert.equal(sanitizer.normalizeRuleTypeLabel("P-avgift endast besök"), "Besöksparkering, avgift");
  assert.equal(sanitizer.normalizeRuleTypeLabel("Avgiftsfri parkering"), "Avgiftsfri parkering");
  assert.equal(sanitizer.normalizeTownCase("STOCKHOLM"), "Stockholm");
  assert.equal(sanitizer.normalizeTownCase("NÄSSJÖ"), "Nässjö");
  assert.equal(sanitizer.normalizeTownCase("Stockholms stad · Norrmalm"), "Stockholms stad · Norrmalm");
  assert.equal(sanitizer.stripMissingAddressNote("Parkering 2 (adress saknas i kartdata)"), "Parkering 2");
  assert.equal(sanitizer.stripMissingAddressNote("Stockholm (address missing in map data)"), "Stockholm");
  assert.equal(sanitizer.isTestOrJunkPlace("Parkering 2 (adress saknas i kartdata)"), true);
  assert.equal(sanitizer.isTestOrJunkPlace("Parkering 12"), true);
  assert.equal(ev.localizeEvType("Typ 2 uttag", false), "Typ 2 (uttag)");
  assert.equal(ev.localizeEvType("Typ 2 uttag", true), "Type 2 (Socket)");
  assert.equal(ev.localizeEvType("Type 2 uttag", true), "Type 2 (Socket)");
  assert.equal(ev.localizeEvType("Type 2 (Uttag)", false), "Typ 2 (uttag)");
  assert.equal(sanitizer.sanitizeAddress("Parkering För Sjukhusbesökare", "Stockholm"), "Parkering för Sjukhusbesökare");
  assert.equal(sanitizer.fixKnownTypos("Endast Rörelsehindrade"), "Endast rörelsehindrade");
});

test("Märsta föreslår inte Årsta (olika begynnelsebokstav)", () => {
  assert.equal(search.suggestDidYouMean("Märsta"), null);
  assert.equal(search.suggestDidYouMean("Märsta", ["Årsta", "Arsta"]), null);
  assert.equal(search.suggestDidYouMean("Sodermaln"), "Södermalm");
});

console.log(`Alla ${passed} kvalitetstester godkända!`);
