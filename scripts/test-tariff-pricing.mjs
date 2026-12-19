// Enhetstester för Stockholms taxeberäkning (Taxa 1–5, helgdagar, kväll/natt, gränser).
import assert from "node:assert/strict";
import { build } from "esbuild";

const bundle = await build({
  entryPoints: ["src/tariff-pricing.ts", "src/data.ts"],
  bundle: true,
  format: "esm",
  platform: "node",
  write: false,
  outdir: "out",
});

const pricingCode = bundle.outputFiles.find((f) => f.path.endsWith("tariff-pricing.js")).text;
const dataCode = bundle.outputFiles.find((f) => f.path.endsWith("data.js")).text;

const pricingMod = await import(`data:text/javascript;base64,${Buffer.from(pricingCode).toString("base64")}`);
const dataMod = await import(`data:text/javascript;base64,${Buffer.from(dataCode).toString("base64")}`);

const { calculateTariffFee, isTariffId, nextFreeBoundary, nextPriceChange } = pricingMod;
const { getCurrentPrice } = dataMod;

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`  ✓ ${name}`);
}

console.log("Kör taxetester för ParkiSthlm...");

test("isTariffId validerar taxa 1–5", () => {
  for (const id of [1, 2, 3, 4, 5]) assert.equal(isTariffId(id), true);
  for (const bad of [0, 6, null, undefined, "3"]) assert.equal(isTariffId(bad), false);
});

test("Taxa 1 kostar alltid 55 kr/tim (vardag, natt, söndag)", () => {
  assert.equal(getCurrentPrice(1, new Date(2026, 3, 14, 12, 0)).amount, 55); // Tisdag 12:00
  assert.equal(getCurrentPrice(1, new Date(2026, 3, 14, 3, 0)).amount, 55);  // Tisdag 03:00
  assert.equal(getCurrentPrice(1, new Date(2026, 3, 19, 14, 0)).amount, 55); // Söndag 14:00
  assert.equal(nextPriceChange(1, new Date(2026, 3, 14, 12, 0)), null);
});

test("Taxa 2: vardag 07–21 (31 kr), natt (20 kr), helg 09–19 (31 kr)", () => {
  assert.equal(getCurrentPrice(2, new Date(2026, 3, 14, 10, 0)).amount, 31); // Tisdag 10:00
  assert.equal(getCurrentPrice(2, new Date(2026, 3, 14, 21, 30)).amount, 20); // Tisdag 21:30
  assert.equal(getCurrentPrice(2, new Date(2026, 3, 18, 8, 30)).amount, 20); // Lördag 08:30
  assert.equal(getCurrentPrice(2, new Date(2026, 3, 18, 12, 0)).amount, 31); // Lördag 12:00
  assert.equal(getCurrentPrice(2, new Date(2026, 3, 19, 20, 0)).amount, 20); // Söndag 20:00
});

test("Taxa 3: vardag 07–19 (20 kr), lördag 11–17 (15 kr), söndag gratis", () => {
  assert.equal(getCurrentPrice(3, new Date(2026, 3, 14, 12, 0)).amount, 20); // Tisdag 12:00
  assert.equal(getCurrentPrice(3, new Date(2026, 3, 14, 19, 0)).amount, 0);  // Tisdag 19:00
  assert.equal(getCurrentPrice(3, new Date(2026, 3, 18, 13, 0)).amount, 15); // Lördag 13:00
  assert.equal(getCurrentPrice(3, new Date(2026, 3, 18, 17, 0)).amount, 0);  // Lördag 17:00
  assert.equal(getCurrentPrice(3, new Date(2026, 3, 19, 13, 0)).amount, 0);  // Söndag 13:00
});

test("Taxa 4 & 5: vardag 07–19, lördag och röda dagar", () => {
  assert.equal(getCurrentPrice(4, new Date(2026, 3, 14, 10, 0)).amount, 10); // Tisdag 10:00
  assert.equal(getCurrentPrice(4, new Date(2026, 3, 18, 12, 0)).amount, 10); // Lördag 12:00
  assert.equal(getCurrentPrice(5, new Date(2026, 3, 14, 10, 0)).amount, 5);  // Tisdag 10:00
  assert.equal(getCurrentPrice(5, new Date(2026, 3, 18, 12, 0)).amount, 0);  // Lördag gratis
  // Nyårsdagen 2026-01-01 (torsdag, röd dag) -> gratis i Taxa 3, 4, 5
  assert.equal(getCurrentPrice(3, new Date(2026, 0, 1, 12, 0)).amount, 0);
  assert.equal(getCurrentPrice(4, new Date(2026, 0, 1, 12, 0)).amount, 0);
  assert.equal(getCurrentPrice(5, new Date(2026, 0, 1, 12, 0)).amount, 0);
});

test("calculateTariffFee beräknar exakt belopp över avgiftsgräns", () => {
  // Taxa 3 tisdag 18:00–20:00: 1 h à 20 kr + 1 h à 0 kr = 20 kr
  const calc = calculateTariffFee(3, new Date(2026, 3, 14, 18, 0), new Date(2026, 3, 14, 20, 0));
  assert.ok(calc);
  assert.equal(Math.round(calc.total), 20);
  assert.equal(calc.segments.length, 2);
  assert.equal(calc.capped, false);
});

test("nextFreeBoundary hittar exakt avgiftsstart på morgonen", () => {
  // Taxa 3 tisdag 06:00 -> avgift börjar 07:00 med 20 kr/tim
  const boundary = nextFreeBoundary(3, new Date(2026, 3, 14, 6, 0));
  assert.ok(boundary);
  assert.equal(boundary.freeBefore, true);
  assert.equal(boundary.amount, 20);
  assert.equal(boundary.at.getHours(), 7);
  assert.equal(boundary.at.getMinutes(), 0);
});

console.log(`Alla ${passed} taxetester godkända!`);
