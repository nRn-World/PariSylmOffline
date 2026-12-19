// Exakt kalenderdags-baserad taxe- och avgiftsberäkning för Stockholms fem taxeområden.
import { classifyStockholmDay, getCurrentPrice, type StockholmDayType, type TariffId } from "./data";

export type TariffFeeSegment = {
  start: Date;
  end: Date;
  amount: number;
  cost: number;
  dateKey: string;
  dayType: StockholmDayType;
};

export type TariffFeeCalculation = {
  valid: boolean;
  error?: string;
  total: number;
  segments: TariffFeeSegment[];
  capped: boolean;
};

export const MAX_FEE_CALCULATION_DAYS = 31;

export function isTariffId(value: unknown): value is TariffId {
  return value === 1 || value === 2 || value === 3 || value === 4 || value === 5;
}

function tariffBoundaryHours(tariff: TariffId, dayType: StockholmDayType): number[] {
  if (tariff === 1) return [0, 24];
  if (tariff === 2) return dayType === "weekday" ? [0, 7, 21, 24] : [0, 9, 19, 24];
  if (tariff === 3 || tariff === 4) {
    if (dayType === "weekday") return [0, 7, 19, 24];
    if (dayType === "eve_or_saturday") return [0, 11, 17, 24];
    return [0, 24];
  }
  return dayType === "weekday" ? [0, 7, 19, 24] : [0, 24];
}

function formatDateKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function roundSek(value: number): number {
  return Math.round(value * 100) / 100;
}

export function calculateTariffFee(tariff: TariffId, start: Date, end: Date): TariffFeeCalculation | null {
  if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || end.getTime() <= start.getTime()) {
    return null;
  }
  const maxMs = MAX_FEE_CALCULATION_DAYS * 24 * 60 * 60 * 1000;
  const capped = end.getTime() - start.getTime() > maxMs;
  const cappedEndMs = capped ? start.getTime() + maxMs : end.getTime();
  const segments: TariffFeeSegment[] = [];
  let total = 0;

  let dayCursor = new Date(start.getFullYear(), start.getMonth(), start.getDate(), 0, 0, 0, 0);
  while (dayCursor.getTime() < cappedEndMs) {
    const dayType = classifyStockholmDay(dayCursor);
    const dateKey = formatDateKey(dayCursor);
    const hours = tariffBoundaryHours(tariff, dayType);

    for (let i = 0; i < hours.length - 1; i += 1) {
      const slotStartMs = new Date(
        dayCursor.getFullYear(),
        dayCursor.getMonth(),
        dayCursor.getDate(),
        hours[i],
        0,
        0,
        0,
      ).getTime();
      const slotEndMs = new Date(
        dayCursor.getFullYear(),
        dayCursor.getMonth(),
        dayCursor.getDate(),
        hours[i + 1],
        0,
        0,
        0,
      ).getTime();

      const segStartMs = Math.max(start.getTime(), slotStartMs);
      const segEndMs = Math.min(cappedEndMs, slotEndMs);
      if (segEndMs <= segStartMs) continue;

      const sampleDate = new Date(segStartMs);
      const amount = getCurrentPrice(tariff, sampleDate).amount;
      const cost = roundSek((amount * (segEndMs - segStartMs)) / 3_600_000);
      total += (amount * (segEndMs - segStartMs)) / 3_600_000;

      segments.push({
        start: new Date(segStartMs),
        end: new Date(segEndMs),
        amount,
        cost,
        dateKey,
        dayType,
      });
    }
    dayCursor = new Date(dayCursor.getFullYear(), dayCursor.getMonth(), dayCursor.getDate() + 1, 0, 0, 0, 0);
  }

  return { valid: true, total: roundSek(total), segments, capped };
}

function collectOrderedBoundaries(tariff: TariffId, from: Date, daysAhead: number): Date[] {
  const result: Date[] = [];
  for (let d = 0; d <= daysAhead; d += 1) {
    const day = new Date(from.getFullYear(), from.getMonth(), from.getDate() + d, 0, 0, 0, 0);
    const hours = tariffBoundaryHours(tariff, classifyStockholmDay(day));
    for (const h of hours) {
      if (h === 24) continue;
      const candidate = new Date(day.getFullYear(), day.getMonth(), day.getDate(), h, 0, 0, 0);
      if (candidate.getTime() > from.getTime()) result.push(candidate);
    }
  }
  return result;
}

/** Nästa gång priset för en taxa ändras (exakta taxegränser upp till 8 dygn framåt). */
export function nextPriceChange(tariff: TariffId, from: Date): { at: Date; amount: number } | null {
  if (tariff === 1) return null;
  const startAmount = getCurrentPrice(tariff, from).amount;
  for (const boundary of collectOrderedBoundaries(tariff, from, 8)) {
    const amount = getCurrentPrice(tariff, boundary).amount;
    if (amount !== startAmount) return { at: boundary, amount };
  }
  return null;
}

/** Nästa gång avgiftsläget skiftar mellan gratis (0 kr) och avgift (söker 8 dygn framåt). */
export function nextFreeBoundary(
  tariff: TariffId,
  from: Date,
): { at: Date; amount: number; freeBefore: boolean } | null {
  let previous = getCurrentPrice(tariff, from).amount;
  for (const boundary of collectOrderedBoundaries(tariff, from, 8)) {
    const amount = getCurrentPrice(tariff, boundary).amount;
    if (amount === previous) continue;
    if (amount === 0 || previous === 0) return { at: boundary, amount, freeBefore: previous === 0 };
    previous = amount;
  }
  return null;
}
