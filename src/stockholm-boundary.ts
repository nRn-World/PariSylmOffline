// Stockholms kommuns gräns (förenklad polygon, ca 150 m noggrannhet) från OpenStreetMap/Nominatim.
// Används för att hålla tjänsten inom Stockholm: platser i Solna, Nacka, Sollentuna, Sigtuna m.fl. filtreras bort.
export const STOCKHOLM_MUNICIPALITY_POLYGON: ReadonlyArray<readonly [number, number]> = [
  [59.39177, 17.76069], [59.38881, 17.76221], [59.38461, 17.77325], [59.37085, 17.78804], [59.36714, 17.78738],
  [59.35512, 17.79629], [59.35818, 17.81621], [59.35089, 17.82986], [59.35253, 17.8394], [59.33935, 17.87013],
  [59.33406, 17.8863], [59.33317, 17.89608], [59.32779, 17.90682], [59.31763, 17.94126], [59.3107, 17.95483],
  [59.30637, 17.94747], [59.29933, 17.90941], [59.29597, 17.90508], [59.29315, 17.89322], [59.28715, 17.88623],
  [59.28622, 17.8653], [59.27957, 17.86798], [59.27454, 17.86349], [59.2732, 17.87215], [59.26811, 17.8779],
  [59.27021, 17.88163], [59.27022, 17.88733], [59.26732, 17.89387], [59.26868, 17.907], [59.27209, 17.9114],
  [59.27896, 17.91528], [59.28775, 17.94797], [59.28642, 17.94669], [59.28225, 17.95614], [59.2743, 17.95527],
  [59.26846, 17.96343], [59.26257, 17.98032], [59.25539, 18.01813], [59.24986, 18.02814], [59.2449, 18.05],
  [59.24672, 18.05223], [59.24063, 18.06313], [59.23816, 18.0612], [59.23941, 18.06531], [59.23389, 18.07374],
  [59.22725, 18.10803], [59.2296, 18.10813], [59.23417, 18.12353], [59.23817, 18.12191], [59.24108, 18.12369],
  [59.2403, 18.12736], [59.2424, 18.13367], [59.22979, 18.19372], [59.24505, 18.19665], [59.24747, 18.20008],
  [59.24627, 18.1807], [59.25118, 18.17478], [59.25205, 18.17074], [59.2627, 18.17034], [59.26575, 18.14973],
  [59.27379, 18.15207], [59.28837, 18.12331], [59.29383, 18.11935], [59.30127, 18.13014], [59.30196, 18.11061],
  [59.3041, 18.11422], [59.30892, 18.11309], [59.31372, 18.1054], [59.31511, 18.10859], [59.31768, 18.10933],
  [59.32023, 18.13857], [59.31866, 18.14925], [59.32084, 18.16032], [59.32533, 18.16389], [59.32823, 18.16036],
  [59.3346, 18.16056], [59.34766, 18.12617], [59.36005, 18.1112], [59.36974, 18.09548], [59.37185, 18.07798],
  [59.37478, 18.07111], [59.3758, 18.04856], [59.37501, 18.04377], [59.37223, 18.04306], [59.37142, 18.03639],
  [59.36553, 18.04358], [59.35684, 18.04901], [59.3544, 18.04504], [59.35018, 18.04329], [59.35113, 18.04071],
  [59.34797, 18.03029], [59.34439, 18.02535], [59.33936, 18.02477], [59.3418, 18.00483], [59.34075, 17.99824],
  [59.34504, 17.98146], [59.35384, 17.96649], [59.36127, 17.95998], [59.36615, 17.95135], [59.37463, 17.92767],
  [59.37814, 17.92916], [59.38055, 17.93464], [59.38733, 17.94053], [59.38986, 17.94696], [59.39793, 17.95488],
  [59.4015, 17.9691], [59.39953, 17.97615], [59.41043, 17.95289], [59.42029, 17.92417], [59.42687, 17.91509],
  [59.43393, 17.9198], [59.43762, 17.9044], [59.44009, 17.90284], [59.44006, 17.89875], [59.43694, 17.89365],
  [59.4302, 17.88845], [59.42662, 17.89384], [59.42542, 17.89119], [59.42367, 17.89191], [59.42269, 17.89454],
  [59.41572, 17.8989], [59.41157, 17.89601], [59.40615, 17.88802], [59.40204, 17.87191], [59.39851, 17.87749],
  [59.39559, 17.87214], [59.39642, 17.86937], [59.38974, 17.86138], [59.38918, 17.85521], [59.38128, 17.83974],
  [59.38171, 17.82491], [59.39151, 17.82725], [59.39918, 17.81715], [59.39051, 17.79869], [59.39843, 17.77947],
  [59.39177, 17.76069],
];

export function isValidCoordinate(lat: number, lng: number): boolean {
  return Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
}

/** Sant när punkten ligger inom Stockholms kommun. Ogiltiga koordinater ger false. */
export function isInsideStockholm(lat: number, lng: number): boolean {
  if (!isValidCoordinate(lat, lng)) return false;
  let inside = false;
  const polygon = STOCKHOLM_MUNICIPALITY_POLYGON;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [latI, lngI] = polygon[i];
    const [latJ, lngJ] = polygon[j];
    const crosses = (latI > lat) !== (latJ > lat)
      && lng < ((lngJ - lngI) * (lat - latI)) / (latJ - latI) + lngI;
    if (crosses) inside = !inside;
  }
  return inside;
}

const NON_STOCKHOLM_TOWNS = new Set([
  "märsta", "marsta", "sigtuna", "arlanda", "rosersberg", "uppsala", "knivsta",
  "sollentuna", "upplands väsby", "upplands vasby", "täby", "taby", "danderyd",
  "djursholm", "stocksund", "eneberg", "lidingö", "lidingo", "nacka", "saltsjöbaden",
  "saltsjobaden", "boo", "tyresö", "tyreso", "haninge", "handen", "vega", "huddinge",
  "flemingsberg", "botkyrka", "tumba", "alby", "fittja", "salem", "rönninge",
  "ronninge", "södertälje", "sodertalje", "ekerö", "ekero", "järfälla", "jarfalla",
  "jakobsberg", "barkarby", "kallhäll", "kallhall", "vallentuna", "norrtälje",
  "norrtalje", "nynäshamn", "nynashamn", "värmdö", "varmdo", "gustavsberg",
  "solna", "sundbyberg", "kungsängen", "kungsangen", "bro", "bålsta", "balsta",
  "vaxholm", "åkersberga", "akersberga", "österåker", "osteraker", "nyköping", "nykoping",
  "nässjö", "nassjo",
]);

/**
 * Returnerar sant om en strukturerad ort/kommun (t.ex. OCM Town eller NOBIL City)
 * uttryckligen ligger utanför Stockholms kommun — fångar felgeokodade poster som
 * råkat få koordinater inne i Stockholm (t.ex. Märsta-poster med nål i Gamla stan).
 */
export function isNonStockholmTown(rawTown: string | undefined): boolean {
  const town = (rawTown ?? "").trim().toLowerCase().replace(/\s+kommun$/i, "").replace(/\s+/g, " ");
  if (!town) return false;
  if (NON_STOCKHOLM_TOWNS.has(town)) return true;
  if (/\b(märsta|marsta|sigtuna|arlanda|uppsala|södertälje|sodertalje|norrtälje|norrtalje|nynäshamn|nynashamn|nyköping|nykoping)\b/i.test(town)) {
    return true;
  }
  return false;
}

/** Fångar uppenbart felgeokodade ortnamn i titel/adress (t.ex. "RB Ymer Äldreboende, Märsta"). */
export function mentionsFarOutsideStockholm(text: string | undefined): boolean {
  const value = (text ?? "").trim();
  if (!value) return false;
  return /\b(märsta|marsta|sigtuna|arlanda|rosersberg|uppsala|knivsta|södertälje|sodertalje|norrtälje|norrtalje|nynäshamn|nynashamn|nyköping|nykoping|bålsta|balsta|kungsängen|kungsangen|enköping|enkoping)\b/i.test(value);
}
