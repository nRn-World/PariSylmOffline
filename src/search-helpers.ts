// Sökintent, stavningsförslag (Levenshtein) och snabbval för ParkiSthlm.
import type { TariffId } from "./data";
import type { CategoryFilter } from "./place-filtering";

export const STOCKHOLM_DISTRICTS = [
  "Södermalm",
  "Norrmalm",
  "Östermalm",
  "Vasastan",
  "Kungsholmen",
  "Gamla stan",
  "City",
  "Hammarby Sjöstad",
  "Liljeholmen",
  "Hornstull",
  "Odenplan",
  "Fridhemsplan",
  "Karlaplan",
  "Solna",
  "Sundbyberg",
  "Bromma",
  "Hägersten",
  "Enskede",
  "Årsta",
  "Nacka",
  "Kista",
  "Spånga",
];

function normalizeSearchToken(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim();
}

export function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  const dp: number[] = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i += 1) {
    let prev = i - 1;
    dp[0] = i;
    for (let j = 1; j <= n; j += 1) {
      const temp = dp[j];
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + cost);
      prev = temp;
    }
  }
  return dp[n];
}

export type SearchIntent =
  | { kind: "category"; category: CategoryFilter }
  | { kind: "cleaning" }
  | { kind: "none" };

export function detectSearchIntent(rawQuery: string): SearchIntent {
  const norm = normalizeSearchToken(rawQuery).replace(/\s+/g, " ");
  if (!norm) return { kind: "none" };

  const tariffMatch = /^(?:taxa|tariff|zon|zone)\s*([1-5])$/.exec(norm);
  if (tariffMatch) {
    return { kind: "category", category: Number(tariffMatch[1]) as TariffId };
  }
  if (/^(gratis|gratis nu|free|free now|avgiftsfri|avgiftsfritt)$/.test(norm)) return { kind: "category", category: "free" };
  if (/^(garage|p-hus|p hus|parkeringshus|parkeringsgarage)$/.test(norm)) return { kind: "category", category: "garage" };
  if (/^(gata|street|gatuparkering)$/.test(norm)) return { kind: "category", category: "street" };
  if (/^(elbil|laddning|laddare|laddplats|laddplatser|elbilsladdning|ev|charging)$/.test(norm)) return { kind: "category", category: "ev" };
  if (/^(mc|motorcykel|motorcycle)$/.test(norm)) return { kind: "category", category: "mc" };
  if (/^(handikapp|rorelsehindrad|rorelsehindrade|accessible|disabled|prh)$/.test(norm)) return { kind: "category", category: "disabled" };
  if (/^(boende|boendeparkering|resident)$/.test(norm)) return { kind: "category", category: "resident" };
  if (/^(stadnatt|stadtid|stadtid snart|stadning|cleaning|cleaning soon|street cleaning)$/.test(norm)) return { kind: "cleaning" };
  return { kind: "none" };
}

export function suggestDidYouMean(rawQuery: string, extraNames: string[] = []): string | null {
  const norm = normalizeSearchToken(rawQuery);
  if (norm.length < 4) return null;

  // En annan verklig ort är inte ett stavfel i ett Stockholmsnamn.
  if (norm === "marsta") return null;
  const candidates = [...STOCKHOLM_DISTRICTS, ...extraNames];
  let bestCandidate: string | null = null;
  let bestDist = Infinity;

  for (const candidate of candidates) {
    const cNorm = normalizeSearchToken(candidate);
    if (cNorm === norm) return null;
    if (!cNorm || cNorm[0] !== norm[0]) continue;
    const maxAllowed = norm.length >= 7 ? 2 : 1;
    const dist = levenshtein(norm, cNorm);
    if (dist > 0 && dist <= maxAllowed && dist < bestDist) {
      bestDist = dist;
      bestCandidate = candidate;
    }
  }
  return bestCandidate;
}
