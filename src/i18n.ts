// Språkstöd: appens källtexter är svenska. På engelska översätts texten i gränssnittet i
// efterhand (ordlista + mönster), så att appens logik och sökord inte påverkas.
// Byte av språk laddar om sidan, så svenska läget kostar ingenting.
import { EN } from "./i18n-en";

export type Lang = "sv" | "en";
const STORAGE_KEY = "parksthlm-lang";

function detectLang(): Lang {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored === "sv" || stored === "en") return stored;
  } catch {
    // localStorage kan saknas i privata fönster.
  }
  // Välj svenska automatiskt om enheten har svenskt språk, annars engelska.
  try {
    if ((navigator.language || "").toLowerCase().startsWith("sv")) return "sv";
  } catch {
    // Fallback till engelska om navigator saknas.
  }
  return "en";
}

export const lang: Lang = detectLang();
export const isEnglish = lang === "en";
export const LOCALE = isEnglish ? "en-GB" : "sv-SE";

export function setLang(next: Lang) {
  try {
    localStorage.setItem(STORAGE_KEY, next);
  } catch {
    // Ingen lagring tillgänglig – valet gäller då bara till nästa start.
  }
  window.location.reload();
}

const normalize = (value: string) => value.replace(/\s+/g, " ").trim();
const cap = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);

const DIRECTIONS: Record<string, string> = {
  vänster: "left", höger: "right", "svagt vänster": "slightly left", "svagt höger": "slightly right",
  "skarpt vänster": "sharp left", "skarpt höger": "sharp right",
};
const onto = (road?: string) => (road ? ` onto ${road}` : "");

// Delar av texten som är kategorinamn (lägre skiftläge i meddelanden).
const lower = (value: string) => translateCore(cap(value)).toLowerCase();
const sub = (value: string) => translateCore(value);

type Pattern = [RegExp, (m: RegExpExecArray) => string];
const PATTERNS: Pattern[] = [
  [/^Taxa (\d+)$/, (m) => `Tariff ${m[1]}`],
  [/^Menade du (.+)\?$/, (m) => `Did you mean ${m[1]}?`],
  [/^Taxa (\d+) enligt gatumarkeringen för (.+)\. Kontrollera alltid skylten på plats\.$/, (m) => `Tariff ${m[1]} according to the street marking for ${m[2]}. Always check the sign on site.`],
  [/^Taxa (\d+) enligt Stockholms stads taxeområde för den här punkten\. Kontrollera alltid skylten på plats\.$/, (m) => `Tariff ${m[1]} according to the City of Stockholm's tariff zone for this point. Always check the sign on site.`],
  [/^Taxa (\d+) – välj rätt zonkod i appen$/, (m) => `Tariff ${m[1]} – choose the right zone code in the app`],
  [/^Taxa (\d+) enligt (?:kartan|taxekartan)$/, (m) => `Tariff ${m[1]} per the map`],
  [/^Taxa (\d+) · (.+)$/, (m) => `Tariff ${m[1]} · ${sub(m[2])}`],
  [/^Stockholm · Taxa (\d+)$/, (m) => `Stockholm · Tariff ${m[1]}`],
  [/^Visa reglerna för taxa (\d+)$/, (m) => `Show the rules for tariff ${m[1]}`],
  [/^Taxa enligt Stockholms stad: (.+)$/, (m) => `Rate per City of Stockholm: ${sub(m[1])}`],
  [/^Taxa: (.+)\. (.+)$/, (m) => `Rate: ${sub(m[1])}. ${m[2]}`],
  [/^Stockholm Parkering: (.+), (.+)\.$/, (m) => `Stockholm Parkering: ${sub(m[1])}, ${m[2]}.`],
  [/^Föreskrift: (.+)$/, (m) => `Regulation: ${m[1]}`],
  [/^Stockholms stad · (.+)$/, (m) => `City of Stockholm · ${m[1]}`],
  [/^Nära (.+)$/, (m) => `Near ${m[1]}`],
  [/^(.+), Nära (.+)$/, (m) => `${sub(m[1])}, Near ${m[2]}`],
  [/^(.+), (.+) \(adress saknas i kartdata\)$/, (m) => `${sub(m[1])}, ${m[2]} (address missing in map data)`],
  [/^Beräknas exakt per kalenderdag och skiftande taxegränser \(vardag, lördag, söndag och helgdag\)\. Taxa (\d+) används och följer valet i taxepanelen\. Skyltning på plats gäller alltid\.$/, (m) => `Calculated per calendar day with exact tariff boundaries (weekday, Saturday, Sunday and public holiday). Tariff ${m[1]} is used and follows the choice in the tariff panel. Signs on site always apply.`],
  [/^Taxa (\d+) · visar gatuparkering med taxa (\d+) i Stockholm$/, (m) => `Tariff ${m[1]} · showing street parking with tariff ${m[2]} in Stockholm`],
  [/^Uppdaterat: (.+) · (\d{2}:\d{2}) · Live$/, (m) => `Updated: ${lower(m[1])} · ${m[2]} · Live`],
  [/^Taxeregler kunde inte uppdateras\. Visar laddade platser med taxa (\d+)\.$/, (m) => `Tariff rules could not be updated. Showing loaded places with tariff ${m[1]}.`],
  [/^Pågår nu till (.+)$/, (m) => `Ongoing until ${m[1]}`],
  [/^Idag (.+)$/, (m) => `Today ${m[1]}`],
  [/^I morgon (.+)$/, (m) => `Tomorrow ${m[1]}`],
  [/^Parkeringsgarage · (.+)$/, (m) => `Parking garage · ${sub(m[1])}`],
  // Körinstruktioner
  [/^Sväng (vänster|höger|svagt vänster|svagt höger|skarpt vänster|skarpt höger)(?: på (.+))?$/, (m) => `Turn ${DIRECTIONS[m[1]]}${onto(m[2])}`],
  [/^Håll (vänster|höger)(?: på (.+))?$/, (m) => `Keep ${DIRECTIONS[m[1]]}${onto(m[2])}`],
  [/^Fortsätt på (.+)$/, (m) => `Continue on ${m[1]}`],
  [/^Kör ut på (.+)$/, (m) => `Drive out onto ${m[1]}`],
  [/^Ta avfart (\d+) i rondellen(?: på (.+))?$/, (m) => `Take exit ${m[1]} at the roundabout${onto(m[2])}`],
  [/^Kör in i rondellen(?: på (.+))?$/, (m) => `Enter the roundabout${onto(m[1])}`],
  [/^Foga in(?: på (.+))?$/, (m) => `Merge${onto(m[1])}`],
  [/^(.+) kvar · Till (.+)$/, (m) => `${m[1]} left · To ${m[2]}`],
  [/^(\d+) min <i>·<\/i> (.+)$/, (m) => `${m[1]} min <i>·</i> ${m[2]}`],
  // Tider och avgifter
  [/^Max (.+)$/, (m) => `Max ${m[1]}`],
  [/^Maxtid (.+) enligt skyltning · lägg till påminnelse$/, (m) => `Max time ${m[1]} according to signs · add a reminder`],
  [/^(\d+) platser$/, (m) => `${m[1]} spots`],
  [/^(\d+) plats$/, (m) => `${m[1]} spot`],
  [/^(.+) kvar$/, (m) => `${m[1]} left`],
  [/^(\d{1,2}:\d{2}) om (.+)$/, (m) => `${m[1]} in ${m[2]}`],
  [/^Gratis parkering från (.+)\.$/, (m) => `Free parking from ${m[1]}.`],
  [/^Avgift (\d+) kr\/tim börjar (.+)\.$/, (m) => `A fee of ${m[1]} SEK/h starts ${m[2]}.`],
  [/^Avgiften ändras till (\d+) kr\/tim (.+)\.$/, (m) => `The fee changes to ${m[1]} SEK/h ${m[2]}.`],
  [/^Avgiften börjar (.+) med (\d+) kr\/tim – flytta bilen eller betala\.$/, (m) => `The fee starts ${m[1]} at ${m[2]} SEK/h – move the car or pay.`],
  [/^Gratis parkering från (.+)$/, (m) => `Free parking from ${m[1]}`],
  [/^(\d+(?:[.,]\d+)?) kr\/tim (?:just nu|dagtid)$/, (m) => `${m[1]} SEK/h ${/dagtid/.test(m.input) ? "daytime" : "now"}`],
  [/^([\d–]+) kr\/månad eller ([\d–]+) kr\/dygn$/, (m) => `${m[1]} SEK/month or ${m[2]} SEK/day`],
  [/^(\d+(?:[.,]\d+)?)[–-](\d+(?:[.,]\d+)?) kr\/tim enligt APCOA$/, (m) => `${m[1]}–${m[2]} SEK/h according to APCOA`],
  // Parkerad bil och P-skiva
  [/^P-skivan har gått ut \((.+)\)\. Flytta bilen\.$/, (m) => `The parking disc has expired (${m[1]}). Move the car.`],
  [/^(\d+) min kvar på P-skivan \((.+)\)\.$/, (m) => `${m[1]} min left on the parking disc (${m[2]}).`],
  [/^P-skiva startad · (.+) – du får en notis när tiden går ut$/, (m) => `Parking disc started · ${m[1]} – you'll get a notification when time is up`],
  [/^Påminnelse (\d+) min innan avgiften ändras eller servicetiden börjar$/, (m) => `Reminder ${m[1]} min before the fee changes or the service time starts`],
  [/^Påminnelse på · (\d+) min innan avgiften ändras eller servicetiden börjar$/, (m) => `Reminder on · ${m[1]} min before the fee changes or the service time starts`],
  [/^Varnar (\d+) min innan avgiften ändras eller servicetiden börjar\. Appen måste vara öppen för systemnotisen\.$/, (m) => `Warns ${m[1]} min before the fee changes or the service time starts. The app must be open for the system notification.`],
  [/^Servicetid (.+): (.+)\. Flytta bilen i tid\.$/, (m) => `Service time ${m[1]}: ${m[2]}. Move the car in time.`],
  [/^Bilens plats sparades · (.+)$/, (m) => `Car location saved · ${sub(m[1])}`],
  [/^Servicetid (måndag|tisdag|onsdag|torsdag|fredag|lördag|söndag) (.+)$/, (m) => `Service time ${({ måndag: "Monday", tisdag: "Tuesday", onsdag: "Wednesday", torsdag: "Thursday", fredag: "Friday", lördag: "Saturday", söndag: "Sunday" } as Record<string, string>)[m[1]]} ${m[2]}`],
  [/^(.+) · Servicetid (.+)$/, (m) => `${sub(m[1])} · Service time ${m[2]}`],
  [/^Nästa tolkade tillfälle: (.+)\. Gäller den markerade gatusträckan\.$/, (m) => `Next interpreted occasion: ${m[1]}. Applies to the marked street section.`],
  [/^(.+) sparad(?: · (.+))? – relevant filter är aktivt$/, (m) => `${m[1]} saved${m[2] ? ` · ${m[2]}` : ""} – the relevant filter is active`],
  [/^Favoriter, (\d+) sparade$/, (m) => `Favourites, ${m[1]} saved`],
  [/^Fordonsprofil, (.+)$/, (m) => `Vehicle profile, ${sub(m[1])}`],
  [/^Ta bort (.+)$/, (m) => `Remove ${m[1]}`],
  [/^Taxa ej karterad här$/, () => "Tariff not mapped here"],
  // Hämtning och meddelanden
  [/^Parkeringar nära (.+) har hämtats$/, (m) => `Parking near ${m[1]} was fetched`],
  [/^Delad parkering finns i listan: (.+)$/, (m) => `Shared parking is in the list: ${m[1]}`],
  [/^Delad parkering tillagd i kartan och listan: (.+)$/, (m) => `Shared parking added to the map and list: ${m[1]}`],
  [/^(\d+) källposter hämtades för (.+) i Stockholmsområdet$/, (m) => `${m[1]} source records were fetched for ${lower(m[2])} in the Stockholm area`],
  [/^(.+) är uppdaterat för hela Stockholmsområdet$/, (m) => `${sub(m[1])} is updated for the whole Stockholm area`],
  [/^(.+) uppdaterat för Stockholm$/, (m) => `${sub(m[1])} updated for Stockholm`],
  [/^All data för (.+) kunde inte hämtas just nu\. Sparad data visas\.$/, (m) => `All data for ${lower(m[1])} could not be fetched right now. Saved data is shown.`],
  [/^Visar (.+) inom (\d+) m(?: från (.+))?$/, (m) => `Showing ${lower(m[1])} within ${m[2]} m${m[3] ? ` of ${sub(m[3])}` : ""}`],
  [/^Kartvyn är bred – visar (.+) inom (\d+) km från kartans mitt$/, (m) => `Map view is wide – showing ${lower(m[1])} within ${m[2]} km of map centre`],
  [/^Visar (.+) i aktuell kartvy$/, (m) => `Showing ${lower(m[1])} in the current map view`],
  [/^(.+) i kartvyn$/, (m) => `${sub(m[1])} in the map view`],
  [/^(.+) i Stockholmsområdet$/, (m) => `${sub(m[1])} in the Stockholm area`],
  [/^(.+) i Stockholm$/, (m) => `${sub(m[1])} in Stockholm`],
  [/^(.+) nära (.+)$/, (m) => `${sub(m[1])} near ${m[2]}`],
  [/^kartans mitt \(max (\d+) km\)$/, (m) => `the map centre (max ${m[1]} km)`],
  [/^Området är för stort för offline-nedladdning\. Zooma in och försök igen \(max (\d+) rutor\)\.$/, (m) => `The area is too large for offline download. Zoom in and try again (max ${m[1]} tiles).`],
  [/^Kunde inte hämta (.+)$/, (m) => `Could not fetch ${m[1]}`],
  [/^Overpass svarade (\d+)$/, (m) => `Overpass responded ${m[1]}`],
  [/^Sparad (.+)$/, (m) => `Saved ${m[1]}`],
  [/^(\d+(?:\.\d+)?) MB$/, (m) => `${m[1]} MB`],
  [/^Max (\d+) min$/, (m) => `Max ${m[1]} min`],
  [/^(.+)-app(?:en)?$/, (m) => `${m[1]} app`],
  [/^Gatuparkering i taxeområde (\d+)\.(?: (.+))?$/, (m) => `Street parking in tariff zone ${m[1]}.${m[2] ? ` ${sub(m[2])}` : ""}`],
  [/^(.+) just nu$/, (m) => `${sub(m[1])} now`],
  [/^Live · (\d{2}:\d{2})$/, (m) => `Live · ${m[1]}`],
  [/^Data uppdaterad (\d{2}:\d{2})$/, (m) => `Data updated ${m[1]}`],
  [/^Visar (\d+) av (\d+) platser(?: \((\d+) synliga på kartan\))?$/, (m) => `Showing ${m[1]} of ${m[2]} places${m[3] ? ` (${m[3]} visible on map)` : ""}`],
  [/^Betala parkering · (.+)$/, (m) => `Pay for parking · ${sub(m[1])}`],
  [/^Gäller ej här \((\d+)\)$/, (m) => `Not valid here (${m[1]})`],
  [/^Minst (\d+) kW$/, (m) => `At least ${m[1]} kW`],
  [/^Kontakt: (.+)$/, (m) => `Connector: ${m[1]}`],
  [/^Operatör: (.+)$/, (m) => `Operator: ${m[1]}`],
  [/^Adress: (.+)$/, (m) => `Address: ${m[1]}`],
  [/^Sök: "(.+)"$/, (m) => `Search: "${m[1]}"`],
  [/^Gammal sparad bil \((\d+) dygn sedan\)\.$/, (m) => `Old saved car (${m[1]} days ago).`],
  [/^Uppskattad avgift hittills: (.+)$/, (m) => `Estimated fee so far: ${sub(m[1])}`],
  [/^Stått (.+)$/, (m) => `Parked ${sub(m[1])}`],
  [/^Källa: (.+) · Uppdaterad (\d{2}:\d{2})(?: · (.+))?$/, (m) => `Source: ${sub(m[1])} · Updated ${m[2]}${m[3] ? ` · ${sub(m[3])}` : ""}`],
  [/^(\d+) uttag(?: · ([\d.,]+) kW)?(.*)$/, (m) => `${m[1]} connectors${m[2] ? ` · ${m[2]} kW` : ""}${sub(m[3])}`],
  [/^Avstånd från vald adress \((.+)\)$/, (m) => `Distance from selected address (${sub(m[1])})`],
  [/^Föreslagen tid: max (.+) enligt skyltning$/, (m) => `Suggested time: max ${m[1]} according to signs`],
  [/^Maxtid överskriden med (.+)$/, (m) => `Max time exceeded by ${m[1]}`],
  [/^Maxtid (.+) – (.+) kvar$/, (m) => `Max time ${m[1]} – ${m[2]} left`],
  [/^Kan inte beräknas automatiskt – sparat pris: (.+)$/, (m) => `Cannot be calculated automatically – saved price: ${m[1]}`],
  [/^Offline klart – (\d+) kartrutor och parkeringsdata är sparade på enheten\.$/, (m) => `Offline ready – ${m[1]} map tiles and parking data are saved on this device.`],
  [/^(\d+) PRH-plats(?:er)?$/, (m) => `${m[1]} PRH space${m[1] === "1" ? "" : "s"}`],
  [/^(\d+) MC-plats(?:er)?$/, (m) => `${m[1]} MC space${m[1] === "1" ? "" : "s"}`],
  [/^(.+) \(adress saknas i kartdata\)$/, (m) => `${m[1]} (address missing in map data)`],
  [/^Parkering för sjukhusbesökare · (.+)$/i, (m) => `Hospital visitor parking · ${m[1]}`],
  [/^Parkering för sjukhusbesökare$/i, () => "Hospital visitor parking"],
  [/^Parkering · Besöksparkering$/i, () => "Parking · Visitor parking"],
  [/^Besöksparkering · (.+)$/i, (m) => `Visitor parking · ${m[1]}`],
  [/^Besöksparkering$/i, () => "Visitor parking"],
  [/^Boendeparkering$/i, () => "Resident parking"],
  [/^Laddplats (.+)$/i, (m) => `Charging spot ${m[1]}`],
  [/^Münchenbryggeriet Event Och Konferens$/i, () => "Münchenbryggeriet Event and Conference"],
  [/^Farsta Sim- och idrottshall$/i, () => "Farsta Swimming and Sports Hall"],
  [/^Endast rörelsehindrade$/i, () => "Disabled parking only"],
  [/^(.+) \(kort \/ automat\)$/i, (m) => `${sub(m[1])} (card / machine)`],
  [/^Info: Parkaden parkeringshus, plan 3$/i, () => "Info: Parkaden car park, level 3"],
  [/^P-hus & Parkering (.+)$/i, (m) => `Parking garage & Parking ${m[1]}`],
  [/^(.+) P-hus & Parkering$/i, (m) => `${m[1]} Parking garage & Parking`],
  [/^P-hus (.+)$/i, (m) => `Parking garage ${m[1]}`],
  [/^(.+), P-hus$/i, (m) => `${m[1]}, Parking garage`],
  [/^(.+) P-hus$/i, (m) => `${m[1]} Parking garage`],
  [/^(.+?) P-hus, mitt$/i, (m) => `${m[1]} Parking garage, central`],
  [/^(.+?) P-hus västra$/i, (m) => `${m[1]} Parking garage, west`],
  [/^(.+?) P-hus, (.+)$/i, (m) => `${m[1]} Parking garage, ${m[2]}`],
  [/^P-hus$/i, () => "Parking garage"],
  [/^Infartsparkering (.+)$/i, (m) => `Park-and-ride ${m[1]}`],
  [/^Infartsparkering$/i, () => "Park-and-ride"],
  [/^Stationsparkering \(markparkering\)$/i, () => "Station parking (surface parking)"],
  [/^Stationsparkering$/i, () => "Station parking"],
];

// Föreskriftstexter från stadens öppna data (t.ex. "Alla dagar 00:00-24:00") översätts ordvis med bevarade mellanrum.
const WORDS: [RegExp, string][] = [
  [/(^|\s)Alla dagar(?=\s|$)/g, "$1All days"],
  [/(^|\s)Vardagar(?=\s|$)/g, "$1Weekdays"],
  [/(^|\s)vardagar(?=\s|$)/g, "$1weekdays"],
  [/(^|\s)Lördagar(?=\s|$)/g, "$1Saturdays"],
  [/(^|\s)lördagar(?=\s|$)/g, "$1Saturdays"],
  [/(^|\s)Söndagar(?=\s|$)/g, "$1Sundays"],
  [/(^|\s)söndagar(?=\s|$)/g, "$1Sundays"],
  [/(^|\s)helgdagar(?=\s|$)/g, "$1public holidays"],
  [/(^|\s)Helgdagar(?=\s|$)/g, "$1Public holidays"],
  [/(^|\s)dag före helgdag(?=\s|$)/g, "$1day before a public holiday"],
  [/(^|\s)övrig tid(?=\s|$)/g, "$1other times"],
  [/(^|\s)dygnet runt(?=\s|$)/g, "$1around the clock"],
  [/(^|\s)och(?=\s|$)/g, "$1and"],
];
const wordwise = (value: string) => WORDS.reduce((text, [pattern, to]) => text.replace(pattern, to), value);

function post(value: string): string {
  return value
    .replace(/(\d),(\d)/g, "$1.$2")
    // \b räknar å/ä/ö som skiljetecken, så ordgränserna skrivs med bokstavsklassen \p{L}.
    .replace(/(?<![\p{L}])kr\/(?:timme|tim)(?![\p{L}])/gu, "SEK/h")
    .replace(/(?<![\p{L}])kr\/månad(?![\p{L}])/gu, "SEK/month")
    .replace(/(?<![\p{L}])kr\/dygn(?![\p{L}])/gu, "SEK/day")
    .replace(/(?<![\p{L}])kr\/kwh/giu, "SEK/kWh")
    .replace(/(?<![\p{L}\/])kr(?![\p{L}\/])/gu, "SEK")
    .replace(/(\d) tim(?![\p{L}])/gu, "$1 h")
    .replace(/(\d) dygn(?![\p{L}])/gu, "$1 days");
}

function translateCore(core: string): string {
  let result: string | undefined = EN[core];
  if (result === undefined) {
    for (const [pattern, build] of PATTERNS) {
      const match = pattern.exec(core);
      if (match) {
        result = build(match);
        break;
      }
    }
  }
  // Flera meningar i rad: översätt var och en för sig om hela texten saknas.
  if (result === undefined && /\.\s+\S/.test(core)) {
    const parts = core.split(/(?<=\.)\s+/);
    if (parts.length > 1 && parts.some((part) => EN[part] !== undefined)) {
      result = parts.map((part) => translateCore(part)).join(" ");
    }
  }
  if (result === undefined && /\d/.test(core)) result = wordwise(core);
  return post(result ?? core);
}

/** Översätter en svensk text till valt språk (svenska returneras oförändrad). */
export function tr(source: string): string {
  if (!isEnglish || !source) return source;
  const match = /^(\s*)([\s\S]*?)(\s*)$/.exec(source);
  if (!match) return source;
  const core = normalize(match[2]);
  if (!core) return source;
  return match[1] + translateCore(core) + match[3];
}

const TRANSLATED_ATTRIBUTES = ["placeholder", "aria-label", "title", "alt", "data-mobile-label"];
const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "CANVAS", "TEXTAREA", "INPUT", "NOSCRIPT"]);

type Record_ = { source: string; shown: string };
const textState = new WeakMap<Node, Record_>();
const attrState = new WeakMap<Element, Map<string, Record_>>();

function translateText(node: Text) {
  const parent = node.parentElement;
  if (!parent || SKIP_TAGS.has(parent.tagName) || parent.closest("[translate='no']")) return;
  const current = node.data;
  const known = textState.get(node);
  if (known && known.shown === current) return;
  const translated = tr(current);
  textState.set(node, { source: current, shown: translated });
  if (translated !== current) node.data = translated;
}

function translateAttributes(element: Element) {
  if (element.closest("[translate='no']")) return;
  for (const attribute of TRANSLATED_ATTRIBUTES) {
    const value = element.getAttribute(attribute);
    if (!value) continue;
    let states = attrState.get(element);
    if (!states) attrState.set(element, (states = new Map()));
    const known = states.get(attribute);
    if (known && known.shown === value) continue;
    const translated = tr(value);
    states.set(attribute, { source: value, shown: translated });
    if (translated !== value) element.setAttribute(attribute, translated);
  }
}

function translateTree(root: Node) {
  if (root.nodeType === Node.TEXT_NODE) {
    translateText(root as Text);
    return;
  }
  if (root.nodeType !== Node.ELEMENT_NODE) return;
  const element = root as Element;
  if (SKIP_TAGS.has(element.tagName)) return;
  translateAttributes(element);
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  let node = walker.nextNode();
  while (node) {
    if (node.nodeType === Node.TEXT_NODE) translateText(node as Text);
    else translateAttributes(node as Element);
    node = walker.nextNode();
  }
}

/** Startar översättningen av gränssnittet (görs bara när språket är engelska). */
export function startTranslator() {
  if (!isEnglish || typeof document === "undefined") return;
  document.documentElement.lang = "en";
  document.title = tr(document.title);
  translateTree(document.body);
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === "childList") record.addedNodes.forEach((added) => translateTree(added));
      else if (record.type === "characterData") translateText(record.target as Text);
      else if (record.type === "attributes") translateAttributes(record.target as Element);
    }
  });
  observer.observe(document.body, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: TRANSLATED_ATTRIBUTES,
  });
}
