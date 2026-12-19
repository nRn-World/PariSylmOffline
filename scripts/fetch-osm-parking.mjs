import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outputFile = path.join(projectRoot, "public", "data", "osm-parking.json");

const NON_PUBLIC = new Set(["private", "no", "permit", "employees"]);
const BBOX = "59.15,17.70,59.50,18.35";
const ENDPOINTS = [
  "https://overpass.openstreetmap.fr/api/interpreter",
  "https://overpass.private.coffee/api/interpreter",
  "https://overpass-api.de/api/interpreter",
];

const KEEP_TAGS = [
  "amenity", "name", "operator", "brand", "parking", "building",
  "fee", "charge", "access", "maxstay", "capacity",
  "capacity:disabled", "disabled:capacity", "disabled",
  "capacity:charging", "capacity:motorcycle", "motorcycle",
  "addr:street", "addr:housenumber", "addr:suburb", "addr:city",
  "description", "payment:easypark", "payment:parkster",
  "payment:epark", "payment:mobill", "payment:app", "website", "ref",
];

const query = `[out:json][timeout:120];(nwr["amenity"="parking"](${BBOX});nwr["amenity"="parking_entrance"](${BBOX}););out center tags;`;

async function fetchOsmStockholm() {
  let lastError;
  for (const endpoint of ENDPOINTS) {
    try {
      console.log(`Hämtar OSM-parkeringar från ${endpoint}...`);
      const res = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
          Accept: "application/json",
          "User-Agent": "ParkiSthlm-data-refresh/1.2",
        },
        body: `data=${encodeURIComponent(query)}`,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const contentType = res.headers.get("content-type") || "";
      const text = await res.text();
      if (!contentType.includes("json") && !text.trim().startsWith("{")) {
        throw new Error(`Ej JSON-svar från ${endpoint}`);
      }
      return JSON.parse(text);
    } catch (err) {
      lastError = err;
      console.warn(`Misslyckades mot ${endpoint}:`, err.message);
    }
  }
  throw lastError ?? new Error("Alla Overpass-servrar misslyckades");
}

const data = await fetchOsmStockholm();
const elements = (data.elements ?? [])
  .filter((el) => {
    const t = el.tags ?? {};
    if (NON_PUBLIC.has(t.access)) return false;
    const lat = Number(el.lat ?? el.center?.lat);
    const lon = Number(el.lon ?? el.center?.lon);
    return Number.isFinite(lat) && Number.isFinite(lon);
  })
  .map((el) => {
    const t = el.tags ?? {};
    const tags = {};
    for (const key of KEEP_TAGS) {
      if (t[key] !== undefined) tags[key] = t[key];
    }
    const lat = Number((el.lat ?? el.center.lat).toFixed(6));
    const lon = Number((el.lon ?? el.center.lon).toFixed(6));
    return { type: el.type, id: el.id, lat, lon, tags };
  });

await mkdir(path.dirname(outputFile), { recursive: true });
const json = JSON.stringify({ elements });
await writeFile(outputFile, json, "utf8");

const ops = {};
for (const el of elements) {
  const op = el.tags.operator || el.tags.brand;
  if (op) ops[op] = (ops[op] || 0) + 1;
}
const topOps = Object.entries(ops).sort((a, b) => b[1] - a[1]).slice(0, 25);
const spanga = elements.filter((e) => Math.abs(e.lat - 59.3865) < 0.003 && Math.abs(e.lon - 17.9036) < 0.005);

console.log(`Sparade ${elements.length} publika OSM-parkeringar (${Math.round(json.length / 1024)} KB) till public/data/osm-parking.json`);
console.log(`Spånga IP / Solhems Hagväg (inom ~300m): ${spanga.length} parkeringar`);
console.log("Vanligaste operatörerna i Stockholm:", topOps);
